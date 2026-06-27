/**
 * Public barrel for the client package — used by the vitest alias
 * `@x402-flight-scaffold/client` and any external importer. Re-exports the
 * component layer, the offline transport, the reducer, and the demo fixture.
 */
export { App } from './App.js';
export type { AppProps } from './App.js';
export { replayTransport, liveTransport, createLiveTransport } from './agentStream.js';
export type { AgentTransport, ReplayOptions, LiveTransportOptions } from './agentStream.js';
export { createBalanceSource } from './balance.js';
export type { AgentBalance, BalanceSource, BalanceSourceOptions } from './balance.js';
export { agentReducer, initialState } from './state.js';
export type { AgentAction, AgentState, Phase, TraceStep } from './state.js';
export { DEN_BOS_FIXTURE, HERO_PROMPT } from './fixtures.js';
