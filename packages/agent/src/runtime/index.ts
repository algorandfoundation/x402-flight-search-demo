// Live runtime composition root (Phase 7). Side-effect-free on import
// (reads process.env only when buildLiveAgentDeps() is called).
export { buildLiveAgentDeps, type AgentRuntimeConfig, type BuildDepsOptions } from './deps.js';
