/** Redis key layout. Only operational metadata is stored — never conversation content. */
export const KEYS = {
  config: 'axiom:cfg:v1',
  secrets: 'axiom:secrets:v1',
  promptCurrent: 'axiom:prompt:current',
  promptVersions: 'axiom:prompt:versions',
  promptSeq: 'axiom:prompt:seq',
  stats: 'axiom:stats',
  modelState: 'axiom:modelstate',
  modelRr: 'axiom:models:rr',
  modelLast: 'axiom:models:last',
  modelsDiscovered: 'axiom:models:discovered',
  adminSession: (sid: string) => `axiom:admin:sess:${sid}`,
  adminThrottle: (ipHash: string) => `axiom:admin:thr:${ipHash}`,
  adminThrottleGlobal: 'axiom:admin:thr:global',
  rateMinute: (ipHash: string, bucket: number) => `axiom:rl:${ipHash}:m:${bucket}`,
  rateHour: (ipHash: string, bucket: number) => `axiom:rl:${ipHash}:h:${bucket}`,
  rateDay: (ipHash: string, bucket: number) => `axiom:rl:${ipHash}:d:${bucket}`,
} as const;

export const QUEUE_KEYS = {
  list: 'axiom:q:list',
  dispatch: 'axiom:q:dispatch',
  metaPrefix: 'axiom:q:meta:',
  meta: (ticket: string) => `axiom:q:meta:${ticket}`,
} as const;
