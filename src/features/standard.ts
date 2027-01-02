import { audio } from "./audio";
import type { AgentFeature } from "./feature";
import { feedback } from "./feedback";
import { howOwnerDecides } from "./how-owner-decides";
import { pageUse } from "./page-use";

export const STANDARD: ReadonlyArray<AgentFeature> = [feedback, audio, pageUse, howOwnerDecides];
