import { logger, task } from "@trigger.dev/sdk";

export type GreetPayload = {
  name: string;
};

/** Subtask: builds a greeting. Always exported so it can be triggered on its own. */
export const greetTask = task({
  id: "greet",
  maxDuration: 30,
  run: async (payload: GreetPayload) => {
    const name = payload.name.trim() || "there";
    logger.info("Greeting someone", { name });

    return { greeting: `Hello ${name}!`, greetedAt: new Date().toISOString() };
  },
});

/** Parent task: triggers the subtask and waits for its result. */
export const welcomeTask = task({
  id: "welcome",
  maxDuration: 120,
  run: async (payload: GreetPayload) => {
    // Never wrap wait.*, triggerAndWait or batchTriggerAndWait in Promise.all.
    const result = await greetTask.triggerAndWait({ name: payload.name });

    if (!result.ok) {
      throw new Error("The greet subtask did not complete");
    }

    logger.info("Greeting received from subtask", result.output);

    return { ...result.output, source: "welcome" };
  },
});
