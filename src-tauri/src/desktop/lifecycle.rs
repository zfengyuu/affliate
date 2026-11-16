use std::{
    future::Future,
    pin::Pin,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};

use tokio::sync::Mutex as AsyncMutex;

pub type ShutdownFuture = Pin<Box<dyn Future<Output = Result<(), String>> + Send + 'static>>;
type ShutdownHook = Arc<dyn Fn() -> ShutdownFuture + Send + Sync + 'static>;

/// Tracks async cleanup callbacks for future managed child processes.
/// Hooks are registered by the process owner and all are awaited before app exit.
#[derive(Default)]
pub struct ShutdownCoordinator {
    hooks: Mutex<Vec<ShutdownHook>>,
    // This mutex is a single-flight gate only; the short-lived registry lock is never
    // held across awaits. A worker hook must not recursively request app shutdown.
    shutdown_gate: AsyncMutex<()>,
    shutdown_started: AtomicBool,
    shutdown_complete: AtomicBool,
}

impl ShutdownCoordinator {
    // Hook is intentionally exposed for future managed sidecar startup (P04); this
    // scaffold currently creates no worker process to register.
    #[allow(dead_code)]
    pub fn register_worker<F, Fut>(&self, stop: F) -> Result<(), String>
    where
        F: Fn() -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<(), String>> + Send + 'static,
    {
        if self.shutdown_started.load(Ordering::Acquire) {
            return Err("shutdown has already started".to_owned());
        }

        let mut hooks = self
            .hooks
            .lock()
            .map_err(|_| "shutdown registry is unavailable".to_owned())?;
        if self.shutdown_started.load(Ordering::Acquire) {
            return Err("shutdown has already started".to_owned());
        }

        let hook: ShutdownHook = Arc::new(move || Box::pin(stop()) as ShutdownFuture);
        hooks.push(hook);
        Ok(())
    }

    pub fn is_complete(&self) -> bool {
        self.shutdown_complete.load(Ordering::Acquire)
    }

    pub async fn shutdown_all(&self) -> Result<(), String> {
        let _shutdown_guard = self.shutdown_gate.lock().await;
        if self.is_complete() {
            return Ok(());
        }

        self.shutdown_started.store(true, Ordering::Release);
        let hooks = self
            .hooks
            .lock()
            .map_err(|_| "shutdown registry is unavailable".to_owned())?
            .clone();

        let mut errors = Vec::new();
        for hook in hooks {
            if let Err(error) = hook().await {
                // Continue stopping remaining workers; do not exit if any worker failed.
                errors.push(error);
            }
        }

        if errors.is_empty() {
            self.shutdown_complete.store(true, Ordering::Release);
            Ok(())
        } else {
            Err(errors.join("; "))
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    };

    use super::ShutdownCoordinator;

    #[test]
    fn awaits_fake_child_cleanup_before_shutdown_returns() {
        let coordinator = ShutdownCoordinator::default();
        let fake_child_running = Arc::new(AtomicBool::new(true));
        let child = fake_child_running.clone();

        coordinator
            .register_worker(move || {
                let child = child.clone();
                async move {
                    tauri::async_runtime::spawn_blocking(|| {
                        std::thread::sleep(std::time::Duration::from_millis(15));
                    })
                    .await
                    .map_err(|error| error.to_string())?;
                    child.store(false, Ordering::Release);
                    Ok(())
                }
            })
            .expect("fake worker registration should succeed before shutdown");

        assert!(fake_child_running.load(Ordering::Acquire));
        tauri::async_runtime::block_on(coordinator.shutdown_all())
            .expect("fake child shutdown should succeed");

        assert!(!fake_child_running.load(Ordering::Acquire));
        assert!(coordinator.is_complete());
    }

    #[test]
    fn successful_cleanup_is_idempotent_and_late_workers_are_rejected() {
        let coordinator = ShutdownCoordinator::default();
        let stop_count = Arc::new(AtomicUsize::new(0));
        let count = stop_count.clone();
        coordinator
            .register_worker(move || {
                let count = count.clone();
                async move {
                    count.fetch_add(1, Ordering::AcqRel);
                    Ok(())
                }
            })
            .unwrap();

        tauri::async_runtime::block_on(coordinator.shutdown_all()).unwrap();
        tauri::async_runtime::block_on(coordinator.shutdown_all()).unwrap();

        assert_eq!(stop_count.load(Ordering::Acquire), 1);
        assert!(coordinator.register_worker(|| async { Ok(()) }).is_err());
    }
}
