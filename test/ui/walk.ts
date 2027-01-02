import { inspect } from "node:util";
import { closeChrome } from "../chrome.ts";
import { dragMenu } from "./drag-menu.ts";
import {
  backToSchedule,
  backWhileLoading,
  leaveAfterViews,
  menuWhileLoading,
  swipeWhileLoading,
} from "./history.ts";
import { pressAfterLostLift, pressRow } from "./press-row.ts";
import { readChat } from "./read-chat.ts";
import {
  callWhileWriting,
  foldWhileWriting,
  returnToAnswer,
  returnToDraft,
  turnWhileCompacting,
  writeAtTheEnd,
} from "./return.ts";
import { scrollWhileResizing } from "./scroll-while-resizing.ts";
import { sendMessage } from "./send-message.ts";

const say = (line: string) => process.stdout.write(`${line}\n`);

/** Longer sequences which need control of both the browser and the incoming news. */
export async function walk(url: string, seed: number): Promise<boolean> {
  const started = performance.now();
  const replay = `npm run test:ui -- --walk ${seed}`;
  say(`Order ${seed}: ${replay}`);
  const walks = [
    pressRow,
    pressAfterLostLift,
    readChat,
    returnToDraft,
    writeAtTheEnd,
    returnToAnswer,
    turnWhileCompacting,
    foldWhileWriting,
    callWhileWriting,
    backToSchedule,
    swipeWhileLoading,
    backWhileLoading,
    menuWhileLoading,
    leaveAfterViews,
    dragMenu,
    sendMessage,
    scrollWhileResizing,
  ];
  let broken = 0;
  try {
    for (const check of walks) {
      try {
        say(`✓ ${await check(url, seed)}`);
      } catch (error) {
        broken++;
        say(`✗ ${check.name}`);
        say(inspect(error));
        say(`Replay: ${replay}`);
      }
    }
  } finally {
    await closeChrome();
  }
  const elapsed = ((performance.now() - started) / 1000).toFixed(1);
  say(`${walks.length} actions in ${elapsed} s in the seeded walk: ${broken} broken.`);
  return broken === 0;
}
