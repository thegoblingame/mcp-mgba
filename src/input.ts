/** Shared raw submission only: profile-specific validation/wait policy lives above it. */
export const VALID_KEYS = ["A", "B", "Select", "Start", "Right", "Left", "Up", "Down", "R", "L"] as const;
export type InputRpc = <T>(method: "press_buttons" | "press_sequence", params: Record<string, unknown>) => Promise<T>;
export interface ButtonReceipt { queued: boolean; queue_size: number }
export interface SequenceReceipt { queued: number; queue_size: number; frames: number }
export function submitButtons(rpc: InputRpc, p: Record<string, unknown>): Promise<ButtonReceipt> {
  return rpc("press_buttons", { buttons: p.buttons, frames: p.frames ?? 1, release_frames: p.release_frames ?? 1 });
}
export function submitSequence(rpc: InputRpc, p: Record<string, unknown>): Promise<SequenceReceipt> {
  return rpc("press_sequence", {
    presses: p.presses,
    ...(p.frames !== undefined ? { frames: p.frames } : {}),
    ...(p.release_frames !== undefined ? { release_frames: p.release_frames } : {}),
  });
}

const COMPACT_PRESS = new RegExp(`^(${VALID_KEYS.join("|")}):([1-9][0-9]*)$`);
/**
 * Turn the compact entries of a press list into the object form the bridge knows:
 * "A:40" is A followed by 40 release frames, i.e. { buttons: ["A"], release_frames: 40 }.
 * Bare names and objects pass through untouched, for the bridge to validate as before.
 * A malformed compact entry throws here, before anything is queued.
 */
export function expandPresses(presses: unknown): unknown {
  if (!Array.isArray(presses)) return presses;
  return presses.map((entry, index) => {
    if (typeof entry !== "string" || !entry.includes(":")) return entry;
    const match = COMPACT_PRESS.exec(entry);
    if (!match) {
      throw new Error(
        `presses[${index}] is "${entry}". Write a button name ("A"), or a button name, a colon and the ` +
        `number of frames to wait after the press ("A:40"). Valid button names: ${VALID_KEYS.join(", ")}. Nothing was pressed.`,
      );
    }
    return { buttons: [match[1]], release_frames: Number(match[2]) };
  });
}
