export function computeNextPollDelayMs(params: {
  nowMs: number;
  activeUntilMs: number;
  activePollMs: number;
  idlePollMs: number;
}): number {
  const activePoll = Math.max(500, Math.round(params.activePollMs));
  const idlePoll = Math.max(activePoll, Math.round(params.idlePollMs));
  return params.nowMs < params.activeUntilMs ? activePoll : idlePoll;
}
