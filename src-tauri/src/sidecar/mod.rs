//! Bounded JSONL process transport for the Node sidecar.
//!
//! The host owns durable jobs in SQLite. The child process receives individual RPC frames only;
//! a process restart never removes or retries a queued database job implicitly.

mod protocol;
pub mod events;

use std::{
    collections::{HashMap, HashSet},
    ffi::OsString,
    io::{self, BufRead, BufReader, Read, Write},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{
        Arc, Condvar, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError, SyncSender, TrySendError},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

#[cfg(target_os = "macos")]
use std::os::{
    fd::AsRawFd,
    unix::{net::UnixStream, process::CommandExt},
};

#[cfg(target_os = "macos")]
use crate::security::SecretValue;

use protocol::{DEFAULT_MAX_FRAME_BYTES, RpcRequest, RpcResponse, SidecarMessage, decode_message};
use serde_json::Value;

pub use protocol::{
    ProtocolError, RpcError, RpcRequest as SidecarRequest, RpcResponse as SidecarResponse,
};

const DEFAULT_MAX_PENDING: usize = 64;
const DEFAULT_MAX_EVENTS: usize = 128;
const DEFAULT_REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
#[cfg(target_os = "macos")]
const TELEGRAM_REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
const DEFAULT_HEARTBEAT_INTERVAL: Duration = Duration::from_secs(10);
const DEFAULT_RESTART_DELAY: Duration = Duration::from_millis(250);
const DEFAULT_STOP_TIMEOUT: Duration = Duration::from_secs(2);
const RETIRE_CONFIRMATION_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Debug, Clone)]
pub enum SidecarError {
    Io(String),
    Unavailable,
    Backpressure,
    Timeout,
    Stopped,
    Protocol(ProtocolError),
    Response(String),
}

impl std::fmt::Display for SidecarError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Io(message) => write!(formatter, "sidecar I/O failed: {message}"),
            Self::Unavailable => formatter.write_str("sidecar is unavailable"),
            Self::Backpressure => formatter.write_str("sidecar request queue is full"),
            Self::Timeout => {
                formatter.write_str("sidecar request timed out; outcome may be unknown")
            }
            Self::Stopped => formatter.write_str("sidecar manager has stopped"),
            Self::Protocol(error) => write!(formatter, "sidecar protocol error: {error}"),
            Self::Response(message) => write!(formatter, "sidecar returned an error: {message}"),
        }
    }
}

impl std::error::Error for SidecarError {}

#[derive(Debug, Clone)]
pub struct SidecarConfig {
    pub executable: PathBuf,
    pub args: Vec<OsString>,
    pub environment: Vec<(OsString, OsString)>,
    pub zalo_pause_latch: Option<Arc<AtomicBool>>,
    pub zalo_personal_enabled: bool,
    pub max_frame_bytes: usize,
    pub max_pending: usize,
    pub max_events: usize,
    pub request_timeout: Duration,
    pub heartbeat_interval: Duration,
    pub restart_delay: Duration,
    pub stop_timeout: Duration,
    #[cfg(target_os = "macos")]
    pub(crate) telegram_credentials: bool,
}

impl SidecarConfig {
    pub fn new(executable: impl Into<PathBuf>) -> Self {
        let executable = resolve_executable(executable.into());
        Self {
            executable,
            args: Vec::new(),
            environment: Vec::new(),
            zalo_pause_latch: None,
            zalo_personal_enabled: false,
            max_frame_bytes: DEFAULT_MAX_FRAME_BYTES,
            max_pending: DEFAULT_MAX_PENDING,
            max_events: DEFAULT_MAX_EVENTS,
            request_timeout: DEFAULT_REQUEST_TIMEOUT,
            heartbeat_interval: DEFAULT_HEARTBEAT_INTERVAL,
            restart_delay: DEFAULT_RESTART_DELAY,
            stop_timeout: DEFAULT_STOP_TIMEOUT,
            #[cfg(target_os = "macos")]
            telegram_credentials: false,
        }
    }
}

fn resolve_executable(executable: PathBuf) -> PathBuf {
    if executable.is_absolute() || executable.components().count() > 1 {
        return executable;
    }
    let Some(search_path) = std::env::var_os("PATH") else {
        return executable;
    };
    for directory in std::env::split_paths(&search_path) {
        let candidate = directory.join(&executable);
        if candidate.is_file() {
            return candidate;
        }
        #[cfg(windows)]
        {
            let candidate = candidate.with_extension("exe");
            if candidate.is_file() {
                return candidate;
            }
        }
    }
    executable
}

struct PendingCall {
    response: SyncSender<Result<RpcResponse, SidecarError>>,
}

enum WriterCommand {
    Frame(Vec<u8>),
    #[cfg(target_os = "macos")]
    TelegramFrame {
        frame: Vec<u8>,
        request_id: String,
        account_id: String,
        bot_id: String,
        value: SecretValue,
        deadline: Instant,
    },
    Stop,
}

struct Session {
    generation: u64,
    retiring: Arc<AtomicBool>,
    writer: SyncSender<WriterCommand>,
    #[cfg(target_os = "macos")]
    telegram_credentials: bool,
    pending: Mutex<HashMap<String, PendingCall>>,
    expired: Mutex<HashSet<String>>,
    max_pending: usize,
    max_frame_bytes: usize,
    fatal: SyncSender<SidecarError>,
}

struct SidecarEvent {
    generation: u64,
    retiring: Arc<AtomicBool>,
    value: Value,
}

struct Shared {
    current: Mutex<Option<Arc<Session>>>,
    current_changed: Condvar,
    events_tx: SyncSender<SidecarEvent>,
    events_rx: Mutex<Receiver<SidecarEvent>>,
    stopping: AtomicBool,
    last_heartbeat: Mutex<Option<Instant>>,
    config: SidecarConfig,
    generation: AtomicU64,
    zalo_source_revision: AtomicU64,
}

#[derive(Clone, Copy)]
pub(crate) struct ZaloSourceRevision {
    counter: u64,
    generation: u64,
}

pub struct SidecarManager {
    shared: Arc<Shared>,
    supervisor: Mutex<Option<JoinHandle<()>>>,
    heartbeat: Mutex<Option<JoinHandle<()>>>,
}

#[derive(Clone)]
pub struct SidecarHandle {
    shared: Arc<Shared>,
}

/// Request handle managed by the desktop app after the child process starts.
pub struct SidecarState(pub SidecarHandle);

struct Runtime {
    child: Child,
    session: Arc<Session>,
    fatal: Receiver<SidecarError>,
}

impl SidecarManager {
    /// Spawn the child and start its monitor. A child that exits unexpectedly is reaped and
    /// relaunched; outstanding calls fail and are never replayed automatically.
    pub fn spawn(config: SidecarConfig) -> Result<Self, SidecarError> {
        if config.max_frame_bytes < 128 || config.max_pending < 2 || config.max_events == 0 {
            return Err(SidecarError::Response("invalid sidecar limits".to_owned()));
        }
        let (events_tx, events_rx) = mpsc::sync_channel(config.max_events);
        let shared = Arc::new(Shared {
            current: Mutex::new(None),
            current_changed: Condvar::new(),
            events_tx,
            events_rx: Mutex::new(events_rx),
            stopping: AtomicBool::new(false),
            last_heartbeat: Mutex::new(None),
            config,
            generation: AtomicU64::new(0),
            zalo_source_revision: AtomicU64::new(0),
        });

        let runtime = launch_child(&shared)?;
        *shared
            .current
            .lock()
            .map_err(|_| SidecarError::Unavailable)? = Some(runtime.session.clone());
        let supervisor_shared = shared.clone();
        let supervisor = thread::Builder::new()
            .name("bonbon-sidecar-supervisor".to_owned())
            .spawn(move || supervise(supervisor_shared, runtime))
            .map_err(|error| SidecarError::Io(error.to_string()))?;
        let heartbeat_shared = shared.clone();
        let heartbeat = thread::Builder::new()
            .name("bonbon-sidecar-heartbeat".to_owned())
            .spawn(move || heartbeat_loop(heartbeat_shared))
            .map_err(|error| SidecarError::Io(error.to_string()))?;

        Ok(Self {
            shared,
            supervisor: Mutex::new(Some(supervisor)),
            heartbeat: Mutex::new(Some(heartbeat)),
        })
    }

    pub fn handle(&self) -> SidecarHandle {
        SidecarHandle {
            shared: self.shared.clone(),
        }
    }

    pub fn stop(&self) -> Result<(), SidecarError> {
        if !self.shared.stopping.swap(true, Ordering::AcqRel) {
            if let Some(session) = self
                .shared
                .current
                .lock()
                .map_err(|_| SidecarError::Unavailable)?
                .as_ref()
            {
                let _ = session.writer.try_send(WriterCommand::Stop);
            }
        }
        if let Some(heartbeat) = self
            .heartbeat
            .lock()
            .map_err(|_| SidecarError::Unavailable)?
            .take()
        {
            heartbeat.join().map_err(|_| SidecarError::Unavailable)?;
        }
        if let Some(supervisor) = self
            .supervisor
            .lock()
            .map_err(|_| SidecarError::Unavailable)?
            .take()
        {
            supervisor.join().map_err(|_| SidecarError::Unavailable)?;
        }
        Ok(())
    }
}

impl Drop for SidecarManager {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}

impl SidecarHandle {
    pub(crate) fn set_zalo_paused(&self, engaged: bool) -> Result<(), SidecarError> {
        if engaged {
            if let Some(latch) = &self.shared.config.zalo_pause_latch {
                latch.store(true, Ordering::Release);
            }
        }
        // When Zalo is disabled, pausing it must never retire the shared child
        // that may still be serving Telegram.
        if !self.shared.config.zalo_personal_enabled {
            // The sender owns clearing this shared latch, after SQLite confirms
            // resume. A disabled adapter must not open the app-wide send gate.
            return Ok(());
        }
        if self.shared.stopping.load(Ordering::Acquire) {
            return Err(SidecarError::Stopped);
        }
        let session = self
            .shared
            .current
            .lock()
            .map_err(|_| SidecarError::Unavailable)?
            .clone();
        let Some(session) = session else {
            // The prior child has already been reaped. A replacement starts paused.
            return if engaged {
                Ok(())
            } else {
                Err(SidecarError::Unavailable)
            };
        };
        let result = self
            .request_in_generation(
                "ZALO_KILL_SWITCH",
                None,
                None,
                serde_json::json!({ "engaged": engaged }),
                None,
                Some(session.generation),
            )
            .and_then(|response| {
                if response.ok
                    && response
                        .result
                        .as_ref()
                        .and_then(|state| state.get("engaged"))
                        .and_then(Value::as_bool)
                        == Some(engaged)
                {
                    return Ok(());
                }
                Err(SidecarError::Response(
                    "Zalo pause state was not confirmed".to_owned(),
                ))
            });

        if engaged && result.is_err() {
            // Even if the child exited during the RPC, its buffered events still
            // belong to this session and must be discarded.
            session.retiring.store(true, Ordering::Release);
            return self.retire_generation(session.generation);
        }
        result
    }

    pub(crate) fn next_zalo_source_revision(&self) -> Result<ZaloSourceRevision, SidecarError> {
        self.active_zalo_source_revision()?
            .ok_or(SidecarError::Unavailable)
    }

    pub(crate) fn zalo_personal_enabled(&self) -> bool {
        self.shared.config.zalo_personal_enabled
    }

    pub(crate) fn active_zalo_source_revision(
        &self,
    ) -> Result<Option<ZaloSourceRevision>, SidecarError> {
        let generation = self
            .shared
            .current
            .lock()
            .map_err(|_| SidecarError::Unavailable)?
            .as_ref()
            .map(|session| session.generation);
        let Some(generation) = generation else {
            // A published generation is cleared only after the supervisor reaps it.
            return Ok(None);
        };
        const MAX_JS_INTEGER: u64 = 9_007_199_254_740_991;
        let previous = self
            .shared
            .zalo_source_revision
            .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |current| {
                (current < MAX_JS_INTEGER).then(|| current + 1)
            })
            .map_err(|_| SidecarError::Unavailable)?;
        Ok(Some(ZaloSourceRevision {
            counter: previous + 1,
            generation,
        }))
    }

    pub(crate) fn request_with_zalo_source_revision(
        &self,
        operation: &str,
        account_id: &str,
        mut payload: Value,
        revision: ZaloSourceRevision,
    ) -> Result<RpcResponse, SidecarError> {
        let object = payload.as_object_mut().ok_or_else(|| {
            SidecarError::Response("Zalo source grant payload must be an object".to_owned())
        })?;
        object.insert("source_revision".to_owned(), revision.counter.into());
        self.request_in_generation(
            operation,
            Some(account_id),
            Some("ZALO_PERSONAL"),
            payload,
            None,
            Some(revision.generation),
        )
    }

    pub(crate) fn sync_zalo_source_grants(
        &self,
        account_id: &str,
        payload: Value,
        revision: ZaloSourceRevision,
    ) -> Result<(), SidecarError> {
        let response = self.request_with_zalo_source_revision(
            "ZALO_SOURCE_GRANTS",
            account_id,
            payload,
            revision,
        );
        if response.is_ok_and(|response| {
            response.ok
                && response
                    .result
                    .as_ref()
                    .and_then(|result| result.get("source_revision"))
                    .and_then(Value::as_u64)
                    .is_some_and(|applied| applied >= revision.counter)
        }) {
            return Ok(());
        }

        // The same bounded request path cannot guarantee a disconnect after a failed
        // update. Signal the supervisor directly and wait for this child to exit.
        self.retire_generation(revision.generation)
    }

    fn retire_generation(&self, generation: u64) -> Result<(), SidecarError> {
        let current = self
            .shared
            .current
            .lock()
            .map_err(|_| SidecarError::Unavailable)?;
        let Some(session) = current
            .as_ref()
            .filter(|session| session.generation == generation)
        else {
            return Ok(());
        };
        session.retiring.store(true, Ordering::Release);
        // A full fatal slot already has a stop signal queued. A disconnected
        // receiver is still subject to the same confirmation below.
        let _ = session.fatal.try_send(SidecarError::Unavailable);
        let (current, _) = self
            .shared
            .current_changed
            .wait_timeout_while(current, RETIRE_CONFIRMATION_TIMEOUT, |current| {
                current
                    .as_ref()
                    .is_some_and(|session| session.generation == generation)
            })
            .map_err(|_| SidecarError::Unavailable)?;
        if current
            .as_ref()
            .is_some_and(|session| session.generation == generation)
        {
            return Err(SidecarError::Timeout);
        }
        Ok(())
    }

    pub fn request(
        &self,
        operation: &str,
        account_id: Option<&str>,
        channel: Option<&str>,
        payload: Value,
        timeout: Option<Duration>,
    ) -> Result<RpcResponse, SidecarError> {
        self.request_in_generation(operation, account_id, channel, payload, timeout, None)
    }

    fn current_session(&self) -> Result<Arc<Session>, SidecarError> {
        if self.shared.stopping.load(Ordering::Acquire) {
            return Err(SidecarError::Stopped);
        }
        self.shared
            .current
            .lock()
            .map_err(|_| SidecarError::Unavailable)?
            .clone()
            .ok_or(SidecarError::Unavailable)
    }

    fn request_in_generation(
        &self,
        operation: &str,
        account_id: Option<&str>,
        channel: Option<&str>,
        payload: Value,
        timeout: Option<Duration>,
        generation: Option<u64>,
    ) -> Result<RpcResponse, SidecarError> {
        let session = self.current_session()?;
        if generation.is_some_and(|expected| expected != session.generation) {
            return Err(SidecarError::Unavailable);
        }
        let request = RpcRequest::new(operation, account_id, channel, payload);
        self.request_in_session(&session, request, timeout)
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn request_telegram(
        &self,
        operation: &str,
        account_id: &str,
        bot_id: &str,
        value: SecretValue,
    ) -> Result<RpcResponse, SidecarError> {
        let session = self.current_session()?;
        if !session.telegram_credentials {
            return Err(SidecarError::Unavailable);
        }
        let request = RpcRequest::new(
            operation,
            Some(account_id),
            Some("TELEGRAM"),
            serde_json::json!({}),
        );
        let frame = request
            .encode(session.max_frame_bytes)
            .map_err(SidecarError::Protocol)?;
        // Admit the public and private halves as one writer command. Backpressure
        // rejects the pair before any private bytes can reach the child.
        let command = WriterCommand::TelegramFrame {
            frame,
            request_id: request.id.clone(),
            account_id: account_id.to_owned(),
            bot_id: bot_id.to_owned(),
            value,
            deadline: Instant::now() + TELEGRAM_REQUEST_TIMEOUT,
        };
        self.enqueue_request(&session, request, command, Some(TELEGRAM_REQUEST_TIMEOUT))
    }

    pub(crate) fn is_current_generation(&self, generation: u64) -> bool {
        self.current_session()
            .is_ok_and(|session| session.generation == generation)
    }

    /// Retire the child's credentials and queued event generation before replacing app data.
    #[cfg(target_os = "macos")]
    pub(crate) fn retire_for_restore(&self) -> Result<(), SidecarError> {
        if self.shared.stopping.load(Ordering::Acquire) {
            return Err(SidecarError::Stopped);
        }
        let current = self
            .shared
            .current
            .lock()
            .map_err(|_| SidecarError::Unavailable)?
            .clone();
        // The supervisor clears the current slot only after reaping the child.
        let Some(session) = current else {
            return Ok(());
        };
        session.retiring.store(true, Ordering::Release);
        let _ = session.fatal.try_send(SidecarError::Unavailable);
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            {
                let current = self
                    .shared
                    .current
                    .lock()
                    .map_err(|_| SidecarError::Unavailable)?;
                if current
                    .as_ref()
                    .is_none_or(|active| active.generation != session.generation)
                {
                    return Ok(());
                }
            }
            if Instant::now() >= deadline {
                return Err(SidecarError::Timeout);
            }
            thread::sleep(Duration::from_millis(25));
        }
    }

    pub(crate) fn acknowledge_telegram_event(
        &self,
        generation: u64,
        account_id: &str,
        event_id: &str,
    ) -> Result<(), SidecarError> {
        let session = self.current_session()?;
        if session.generation != generation {
            return Err(SidecarError::Unavailable);
        }
        let request = RpcRequest::new(
            "ACK_TELEGRAM_EVENT",
            Some(account_id),
            Some("TELEGRAM"),
            serde_json::json!({ "event_id": event_id }),
        );
        let response = self.request_in_session(&session, request, Some(Duration::from_secs(3)))?;
        if response.ok
            && response
                .result
                .as_ref()
                .and_then(|v| v.get("acknowledged"))
                .and_then(Value::as_bool)
                == Some(true)
        {
            return Ok(());
        }
        Err(SidecarError::Unavailable)
    }

    fn request_in_session(
        &self,
        session: &Session,
        request: RpcRequest,
        timeout: Option<Duration>,
    ) -> Result<RpcResponse, SidecarError> {
        let frame = request
            .encode(session.max_frame_bytes)
            .map_err(SidecarError::Protocol)?;
        self.enqueue_request(session, request, WriterCommand::Frame(frame), timeout)
    }

    fn enqueue_request(
        &self,
        session: &Session,
        request: RpcRequest,
        command: WriterCommand,
        timeout: Option<Duration>,
    ) -> Result<RpcResponse, SidecarError> {
        let (response_tx, response_rx) = mpsc::sync_channel(1);

        {
            let mut pending = session
                .pending
                .lock()
                .map_err(|_| SidecarError::Unavailable)?;
            if session.retiring.load(Ordering::Acquire) {
                return Err(SidecarError::Unavailable);
            }
            let pending_limit = if request.op == "HEALTH" {
                session.max_pending
            } else {
                session.max_pending - 1 // Reserve one queue slot for a liveness probe.
            };
            if pending.len() >= pending_limit {
                return Err(SidecarError::Backpressure);
            }
            pending.insert(
                request.id.clone(),
                PendingCall {
                    response: response_tx,
                },
            );
        }

        match session.writer.try_send(command) {
            Ok(()) => {}
            Err(TrySendError::Full(_)) => {
                session
                    .pending
                    .lock()
                    .ok()
                    .and_then(|mut map| map.remove(&request.id));
                return Err(SidecarError::Backpressure);
            }
            Err(TrySendError::Disconnected(_)) => {
                session
                    .pending
                    .lock()
                    .ok()
                    .and_then(|mut map| map.remove(&request.id));
                return Err(SidecarError::Unavailable);
            }
        }

        let wait = timeout.unwrap_or(self.shared.config.request_timeout);
        match response_rx.recv_timeout(wait) {
            Ok(result) => result,
            Err(RecvTimeoutError::Timeout) => {
                if let Ok(mut pending) = session.pending.lock() {
                    pending.remove(&request.id);
                }
                if let Ok(mut expired) = session.expired.lock() {
                    if expired.len() >= session.max_pending * 4 {
                        expired.clear();
                    }
                    expired.insert(request.id);
                }
                Err(SidecarError::Timeout)
            }
            Err(RecvTimeoutError::Disconnected) => Err(SidecarError::Unavailable),
        }
    }

    /// Performs an explicit HEALTH RPC and records its successful monotonic timestamp.
    pub fn heartbeat(&self) -> Result<RpcResponse, SidecarError> {
        let response = self.request(
            "HEALTH",
            None,
            None,
            Value::Object(Default::default()),
            None,
        )?;
        if response.ok {
            if let Ok(mut last) = self.shared.last_heartbeat.lock() {
                *last = Some(Instant::now());
            }
        }
        Ok(response)
    }

    pub fn last_heartbeat(&self) -> Option<Instant> {
        self.shared
            .last_heartbeat
            .lock()
            .ok()
            .and_then(|value| *value)
    }

    pub fn recv_event(&self, timeout: Duration) -> Result<Value, SidecarError> {
        self.recv_scoped_event(timeout).map(|(_, event)| event)
    }

    pub(crate) fn recv_scoped_event(
        &self,
        timeout: Duration,
    ) -> Result<(u64, Value), SidecarError> {
        let receiver = self
            .shared
            .events_rx
            .lock()
            .map_err(|_| SidecarError::Unavailable)?;
        let started = Instant::now();
        loop {
            let event = receiver
                .recv_timeout(timeout.saturating_sub(started.elapsed()))
                .map_err(|error| match error {
                    RecvTimeoutError::Timeout => SidecarError::Timeout,
                    RecvTimeoutError::Disconnected => SidecarError::Unavailable,
                })?;
            if !event.retiring.load(Ordering::Acquire)
                && self.is_current_generation(event.generation)
            {
                return Ok((event.generation, event.value));
            }
            if started.elapsed() >= timeout {
                return Err(SidecarError::Timeout);
            }
        }
    }

    pub fn heartbeat_interval(&self) -> Duration {
        self.shared.config.heartbeat_interval
    }
}

fn launch_child(shared: &Arc<Shared>) -> Result<Runtime, SidecarError> {
    let mut command = Command::new(&shared.config.executable);
    command.env_clear();
    command
        .args(&shared.config.args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(target_os = "macos")]
    let telegram_pipes = if shared.config.telegram_credentials {
        Some(configure_telegram_pipe(&mut command)?)
    } else {
        None
    };
    // Never inherit ambient environment. Only the opt-in Zalo flag explicitly
    // supplied by Rust may cross the process boundary.
    for (key, value) in &shared.config.environment {
        if matches!(key.to_str(), Some("BONBON_ENABLE_UNOFFICIAL_ZALO_PERSONAL")) {
            command.env(key, value);
        }
    }
    if let Some(latch) = &shared.config.zalo_pause_latch {
        command.env(
            "BONBON_ZALO_KILL_SWITCH_ENGAGED",
            if latch.load(Ordering::Acquire) {
                "1"
            } else {
                "0"
            },
        );
    }
    let mut child = command
        .spawn()
        .map_err(|error| SidecarError::Io(error.to_string()))?;
    #[cfg(target_os = "macos")]
    let telegram_pipe = telegram_pipes.map(|(parent, child_end)| {
        drop(child_end);
        parent
    });
    let stdin = child.stdin.take().ok_or(SidecarError::Unavailable)?;
    let stdout = child.stdout.take().ok_or(SidecarError::Unavailable)?;
    if let Some(stderr) = child.stderr.take() {
        thread::Builder::new()
            .name("bonbon-sidecar-stderr".to_owned())
            .spawn(move || {
                let mut sink = io::sink();
                let mut reader = BufReader::new(stderr);
                let _ = io::copy(&mut reader, &mut sink);
            })
            .map_err(|error| SidecarError::Io(error.to_string()))?;
    }

    let generation = shared.generation.fetch_add(1, Ordering::AcqRel) + 1;
    let (writer_tx, writer_rx) = mpsc::sync_channel(shared.config.max_pending);
    let (fatal_tx, fatal_rx) = mpsc::sync_channel(1);
    let session = Arc::new(Session {
        generation,
        retiring: Arc::new(AtomicBool::new(false)),
        writer: writer_tx,
        #[cfg(target_os = "macos")]
        telegram_credentials: telegram_pipe.is_some(),
        pending: Mutex::new(HashMap::new()),
        expired: Mutex::new(HashSet::new()),
        max_pending: shared.config.max_pending,
        max_frame_bytes: shared.config.max_frame_bytes,
        fatal: fatal_tx.clone(),
    });

    let writer_fatal = fatal_tx.clone();
    thread::Builder::new()
        .name(format!("bonbon-sidecar-stdin-{generation}"))
        .spawn(move || {
            writer_loop(
                stdin,
                writer_rx,
                writer_fatal,
                #[cfg(target_os = "macos")]
                telegram_pipe,
            )
        })
        .map_err(|error| SidecarError::Io(error.to_string()))?;

    let reader_session = session.clone();
    let reader_events = shared.events_tx.clone();
    let reader_fatal = fatal_tx.clone();
    let max_frame_bytes = shared.config.max_frame_bytes;
    thread::Builder::new()
        .name(format!("bonbon-sidecar-stdout-{generation}"))
        .spawn(move || {
            reader_loop(
                stdout,
                reader_session,
                reader_events,
                reader_fatal,
                max_frame_bytes,
            )
        })
        .map_err(|error| SidecarError::Io(error.to_string()))?;

    Ok(Runtime {
        child,
        session,
        fatal: fatal_rx,
    })
}

fn writer_loop(
    mut stdin: impl Write,
    receiver: Receiver<WriterCommand>,
    fatal: SyncSender<SidecarError>,
    #[cfg(target_os = "macos")] mut telegram_pipe: Option<UnixStream>,
) {
    while let Ok(command) = receiver.recv() {
        let frame = match command {
            WriterCommand::Frame(frame) => frame,
            #[cfg(target_os = "macos")]
            WriterCommand::TelegramFrame {
                frame,
                request_id,
                account_id,
                bot_id,
                value,
                deadline,
            } => {
                if Instant::now() >= deadline {
                    continue;
                }
                let result = telegram_pipe
                    .as_mut()
                    .ok_or(SidecarError::Unavailable)
                    .and_then(|pipe| {
                        write_telegram_credential(pipe, &request_id, &account_id, &bot_id, &value)
                            .map_err(|_| SidecarError::Unavailable)
                    });
                if let Err(error) = result {
                    // A failed write may leave a partial frame on the private stream.
                    let _ = fatal.try_send(error);
                    break;
                }
                frame
            }
            WriterCommand::Stop => break,
        };
        if let Err(error) = stdin.write_all(&frame).and_then(|_| stdin.flush()) {
            let _ = fatal.try_send(SidecarError::Io(error.to_string()));
            break;
        }
    }
}

fn heartbeat_loop(shared: Arc<Shared>) {
    let interval = shared
        .config
        .heartbeat_interval
        .max(Duration::from_millis(50));
    let handle = SidecarHandle {
        shared: shared.clone(),
    };
    while !shared.stopping.load(Ordering::Acquire) {
        let started = Instant::now();
        while !shared.stopping.load(Ordering::Acquire) && started.elapsed() < interval {
            thread::sleep(
                Duration::from_millis(50).min(interval.saturating_sub(started.elapsed())),
            );
        }
        if shared.stopping.load(Ordering::Acquire) {
            break;
        }
        if let Err(error) = handle.heartbeat() {
            if matches!(error, SidecarError::Timeout) {
                if let Ok(current) = shared.current.lock() {
                    if let Some(session) = current.as_ref() {
                        let _ = session.fatal.try_send(SidecarError::Unavailable);
                    }
                }
            }
        }
    }
}

fn reader_loop(
    stdout: impl Read,
    session: Arc<Session>,
    events: SyncSender<SidecarEvent>,
    fatal: SyncSender<SidecarError>,
    max_frame_bytes: usize,
) {
    let mut reader = BufReader::new(stdout);
    loop {
        let frame = match read_limited_line(&mut reader, max_frame_bytes) {
            Ok(Some(frame)) => frame,
            Ok(None) => {
                let _ = fatal.try_send(SidecarError::Unavailable);
                return;
            }
            Err(error) => {
                let _ = fatal.try_send(SidecarError::Protocol(error));
                return;
            }
        };
        match decode_message(&frame) {
            Ok(SidecarMessage::Response(response)) => {
                let pending = session
                    .pending
                    .lock()
                    .ok()
                    .and_then(|mut pending| pending.remove(&response.request_id));
                if let Some(pending) = pending {
                    let _ = pending.response.send(Ok(response));
                } else if session
                    .expired
                    .lock()
                    .ok()
                    .is_some_and(|expired| expired.contains(&response.request_id))
                {
                    // Timed-out calls can finish late; their unique IDs are never reused.
                    continue;
                } else {
                    let _ =
                        fatal.try_send(SidecarError::Protocol(ProtocolError::CorrelationMismatch));
                    return;
                }
            }
            Ok(SidecarMessage::Event(value)) => {
                if session.retiring.load(Ordering::Acquire) {
                    continue;
                }
                let event = SidecarEvent {
                    generation: session.generation,
                    retiring: session.retiring.clone(),
                    value,
                };
                if events.send(event).is_err() {
                    let _ = fatal.try_send(SidecarError::Unavailable);
                    return;
                }
            }
            Err(error) => {
                let _ = fatal.try_send(SidecarError::Protocol(error));
                return;
            }
        }
    }
}

fn read_limited_line<R: BufRead>(
    reader: &mut R,
    max_frame_bytes: usize,
) -> Result<Option<Vec<u8>>, ProtocolError> {
    let mut line = Vec::with_capacity(1024);
    loop {
        let available = reader
            .fill_buf()
            .map_err(|_| ProtocolError::MalformedJson)?;
        if available.is_empty() {
            if line.is_empty() {
                return Ok(None);
            }
            return Err(ProtocolError::MissingNewline);
        }
        let newline = available.iter().position(|byte| *byte == b'\n');
        let take = newline.map_or(available.len(), |index| index + 1);
        if line.len().saturating_add(take) > max_frame_bytes {
            return Err(ProtocolError::FrameTooLarge);
        }
        line.extend_from_slice(&available[..take]);
        reader.consume(take);
        if newline.is_some() {
            return Ok(Some(line));
        }
    }
}

fn supervise(shared: Arc<Shared>, mut runtime: Runtime) {
    loop {
        if !monitor_runtime(&shared, &mut runtime) || shared.stopping.load(Ordering::Acquire) {
            break;
        }
        thread::sleep(shared.config.restart_delay);
        if shared.stopping.load(Ordering::Acquire) {
            break;
        }
        // Publish the child under the same lock used to capture a pause target.
        // A pause either sees this child or its latch is set before launch reads it.
        let Ok(mut current) = shared.current.lock() else {
            break;
        };
        match launch_child(&shared) {
            Ok(restarted) => {
                *current = Some(restarted.session.clone());
                runtime = restarted;
            }
            Err(_) => continue,
        }
    }
}

fn monitor_runtime(shared: &Arc<Shared>, runtime: &mut Runtime) -> bool {
    while !shared.stopping.load(Ordering::Acquire) {
        if runtime.fatal.try_recv().is_ok() {
            break;
        }
        if matches!(runtime.child.try_wait(), Ok(Some(_)) | Err(_)) {
            break;
        }
        thread::sleep(Duration::from_millis(25));
    }
    let _ = runtime.session.writer.try_send(WriterCommand::Stop);
    let deadline = Instant::now()
        + if shared.stopping.load(Ordering::Acquire) {
            shared.config.stop_timeout
        } else {
            Duration::ZERO
        };
    let reaped = loop {
        match runtime.child.try_wait() {
            Ok(Some(_)) => break true,
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(25)),
            _ => {
                let _ = runtime.child.kill();
                break runtime.child.wait().is_ok();
            }
        }
    };
    if reaped {
        if let Ok(mut current) = shared.current.lock() {
            if current
                .as_ref()
                .is_some_and(|active| active.generation == runtime.session.generation)
            {
                *current = None;
                shared.current_changed.notify_all();
            }
        }
    }
    fail_pending(
        &runtime.session,
        if shared.stopping.load(Ordering::Acquire) {
            SidecarError::Stopped
        } else {
            SidecarError::Unavailable
        },
    );
    reaped
}

fn fail_pending(session: &Arc<Session>, error: SidecarError) {
    if let Ok(mut pending) = session.pending.lock() {
        for (_, call) in pending.drain() {
            let _ = call.response.send(Err(error.clone()));
        }
    }
}

#[cfg(test)]
mod tests;

#[cfg(target_os = "macos")]
const TELEGRAM_CREDENTIAL_FD: i32 = 42;

#[cfg(target_os = "macos")]
fn configure_telegram_pipe(
    command: &mut Command,
) -> Result<(UnixStream, UnixStream), SidecarError> {
    unsafe extern "C" {
        fn dup2(old_fd: i32, new_fd: i32) -> i32;
        fn fcntl(fd: i32, command: i32, ...) -> i32;
    }
    const F_SETFD: i32 = 2;

    let (parent, child) = UnixStream::pair().map_err(|_| SidecarError::Unavailable)?;
    parent
        .set_write_timeout(Some(Duration::from_secs(1)))
        .map_err(|_| SidecarError::Unavailable)?;
    let child_fd = child.as_raw_fd();
    command.arg("--telegram-credential-pipe").env_clear();
    // Both endpoints are close-on-exec by default. In the child alone, expose the
    // receive endpoint at the one agreed descriptor. The caller retains ownership
    // through spawn; the closure calls only async-signal-safe POSIX operations.
    unsafe {
        command.pre_exec(move || {
            if child_fd == TELEGRAM_CREDENTIAL_FD {
                if fcntl(child_fd, F_SETFD, 0_i32) == -1 {
                    return Err(io::Error::last_os_error());
                }
            } else if dup2(child_fd, TELEGRAM_CREDENTIAL_FD) == -1 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    Ok((parent, child))
}

#[cfg(target_os = "macos")]
fn write_telegram_credential(
    output: &mut impl Write,
    request_id: &str,
    account_id: &str,
    bot_id: &str,
    value: &SecretValue,
) -> io::Result<()> {
    let parts = [
        request_id.as_bytes(),
        account_id.as_bytes(),
        bot_id.as_bytes(),
        value.expose_bytes(),
    ];
    if parts.iter().any(|part| part.is_empty())
        || parts.iter().map(|part| part.len()).sum::<usize>() > 504
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "invalid Telegram credential frame",
        ));
    }
    for part in parts {
        output.write_all(&(part.len() as u16).to_be_bytes())?;
    }
    for part in parts {
        output.write_all(part)?;
    }
    output.flush()
}

#[cfg(all(test, target_os = "macos"))]
#[test]
fn telegram_private_descriptor_matches_request_for_fake_child() {
    use serde_json::json;
    let mut config = SidecarConfig::new("/usr/bin/perl");
    config.telegram_credentials = true;
    config.args.extend([
        OsString::from("-e"),
        OsString::from(
            r#"
            use strict;
            use JSON::PP qw(decode_json encode_json);
            open my $pipe, "<&=42" or exit 3;
            read($pipe, my $header, 8) == 8 or exit 4;
            my ($requestId, $account, $bot, $value);
            my @size = unpack("n4", $header);
            for my $part (\$requestId, \$account, \$bot, \$value) {
                my $wanted = shift @size;
                read($pipe, $$part, $wanted) == $wanted or exit 5;
            }
            my $raw = <STDIN>;
            my $request = decode_json($raw);
            $request->{id} eq $requestId && $request->{accountId} eq $account
                && $request->{channel} eq "TELEGRAM" && $bot eq "42"
                && $value eq "42:" . ("A" x 40) && index($raw, $value) == -1
                && !grep { index($_, $value) >= 0 } (@ARGV, values %ENV) or exit 6;
            print encode_json({v => 1, requestId => $requestId, ok => JSON::PP::true,
                               result => {state => "CONNECTED"}}), "\n";
        "#,
        ),
        OsString::from("--"),
    ]);
    let manager = SidecarManager::spawn(config).unwrap();
    let handle = manager.handle();
    let mut value = b"42:".to_vec();
    value.extend([b'A'; 40]);
    let response = handle
        .request_telegram("CONNECT", "telegram:42", "42", SecretValue::new(value))
        .unwrap();
    assert_eq!(response.result, Some(json!({"state":"CONNECTED"})));
    manager.stop().unwrap();
}

#[cfg(all(test, target_os = "macos"))]
#[test]
fn telegram_backpressure_does_not_write_an_unpaired_private_frame() {
    use serde_json::json;

    let mut config = SidecarConfig::new("/usr/bin/perl");
    config.telegram_credentials = true;
    config.max_pending = 2;
    config.heartbeat_interval = Duration::from_secs(60);
    config.args.extend([
        OsString::from("-e"),
        OsString::from(
            r#"
            use strict;
            use JSON::PP qw(decode_json encode_json);
            $| = 1;
            open my $pipe, "<&=42" or exit 3;
            sub private_id {
                read($pipe, my $header, 8) == 8 or exit 4;
                my @parts = map {
                    read($pipe, my $part, $_) == $_ or exit 5;
                    $part
                } unpack("n4", $header);
                return $parts[0];
            }
            sub reply {
                my ($req) = @_;
                print encode_json({v => 1, requestId => $req->{id}, ok => JSON::PP::true,
                                   result => {accountId => $req->{accountId}}}), "\n";
            }
            my $first_id = private_id();
            my $first = decode_json(scalar <STDIN>);
            $first->{id} eq $first_id && $first->{accountId} eq "telegram:42" or exit 6;
            print encode_json({v => 1, eventId => "first-held"}), "\n";
            my $health = decode_json(scalar <STDIN>);
            $health->{op} eq "HEALTH" or exit 7;
            reply($first);
            reply($health);

            my $next_id = private_id();
            my $next = decode_json(scalar <STDIN>);
            $next->{id} eq $next_id && $next->{accountId} eq "telegram:43" or exit 8;
            reply($next);
            while (<STDIN>) { reply(decode_json($_)); }
            "#,
        ),
        OsString::from("--"),
    ]);
    let manager = SidecarManager::spawn(config).unwrap();
    let handle = manager.handle();
    let generation = handle.current_session().unwrap().generation;
    let first = thread::spawn({
        let handle = handle.clone();
        move || {
            let value = SecretValue::new(format!("42:{}", "A".repeat(40)).into_bytes());
            handle.request_telegram("CONNECT", "telegram:42", "42", value)
        }
    });
    assert_eq!(
        handle.recv_event(Duration::from_secs(2)).unwrap()["eventId"],
        "first-held"
    );

    let second = || {
        let value = SecretValue::new(format!("43:{}", "B".repeat(40)).into_bytes());
        handle.request_telegram("CONNECT", "telegram:43", "43", value)
    };
    assert!(matches!(second(), Err(SidecarError::Backpressure)));
    assert!(handle.heartbeat().unwrap().ok);
    assert_eq!(
        first.join().unwrap().unwrap().result,
        Some(json!({"accountId": "telegram:42"}))
    );
    assert_eq!(
        second().unwrap().result,
        Some(json!({"accountId": "telegram:43"}))
    );
    let session = handle.current_session().unwrap();
    assert_eq!(session.generation, generation);
    assert!(session.pending.lock().unwrap().is_empty());
    manager.stop().unwrap();
}

#[cfg(all(test, target_os = "macos"))]
#[test]
fn telegram_writer_drops_both_halves_of_an_expired_command() {
    let (pipe, mut peer) = UnixStream::pair().unwrap();
    let (writer, commands) = mpsc::sync_channel(2);
    assert!(
        writer
            .send(WriterCommand::TelegramFrame {
                frame: b"expired request\n".to_vec(),
                request_id: "fixture".into(),
                account_id: "telegram:42".into(),
                bot_id: "42".into(),
                value: SecretValue::new(b"fixture".to_vec()),
                deadline: Instant::now(),
            })
            .is_ok()
    );
    assert!(
        writer
            .send(WriterCommand::Frame(b"next request\n".to_vec()))
            .is_ok()
    );
    drop(writer);

    let (fatal, errors) = mpsc::sync_channel(1);
    let mut public = Vec::new();
    writer_loop(&mut public, commands, fatal, Some(pipe));

    let mut private = Vec::new();
    peer.read_to_end(&mut private).unwrap();
    assert!(private.is_empty());
    assert_eq!(public, b"next request\n");
    assert!(errors.try_recv().is_err());
}
