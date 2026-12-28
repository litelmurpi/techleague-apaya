/** What the agents of one run are doing right now, for the live trace. It carries no input or result of a tool. */
export type Progress = {
  /** An agent starts: its model is being asked. */
  agent(agent: string, modelId: string): void;
  /** A tool starts. Call the returned function once, when it ended. */
  tool(step: { agent: string; modelId: string; tool: string }): (status: string, durationMs: number) => void;
};

export const noProgress: Progress = { agent: () => {}, tool: () => () => {} };
