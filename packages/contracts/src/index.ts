/**
 * Bòn Bon Automation — Shared Contracts Package
 * Schema Version: 1
 *
 * Single entry point for shared types, contracts, enums, and schemas
 * across React UI (Tauri WebView), Rust Core, and Node.js Sidecar.
 */

// Common utilities, brands, and results
export * from './common.ts';

// Domain enums & error codes
export * from './enums.ts';

// Data models & DTOs
export * from './models.ts';

// Tauri IPC interface & command/event maps
export * from './ipc.ts';

// Node.js Sidecar Stdin/Stdout NDJSON protocol & zero-secret guard
export * from './sidecar.ts';

// Affiliate core types
export * from './affiliate.ts';

// Marketplace capabilities
export * from './marketplaces.ts';

// Channel adapter types
export * from './channels.ts';

// Route constraints & validation
export * from './routes.ts';
