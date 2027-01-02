import { audio } from "./audio";
import type { AgentFeature } from "./feature";
import { feedback } from "./feedback";
import { pageUse } from "./page-use";

export const STANDARD: ReadonlyArray<AgentFeature> = [feedback, audio, pageUse];
