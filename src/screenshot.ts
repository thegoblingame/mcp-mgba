import { readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

/** Where a screenshot goes, and how the result refers to it. */
export interface ScreenshotTarget { path: string; shown: string }

/** Next number per "<dir>|<prefix>", so the folder is listed once and never again. */
const counters = new Map<string, number>();

/** Letters, digits and dashes only, so a label can never leave the folder or break the name. */
function cleanLabel(label: unknown): string {
  if (typeof label !== "string") return "";
  return label.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
}

/**
 * A server-chosen file: `<prefix><NNNN>[_<label>].png` in MGBA_SCREENSHOT_DIR (prefix from
 * MGBA_SCREENSHOT_PREFIX), numbered in the order taken. Without MGBA_SCREENSHOT_DIR it goes
 * to the system temp folder. Numbering starts after the highest number already in the
 * folder for that prefix, so a restarted server never overwrites an earlier picture.
 * The result shows only the file name: the caller did not choose the folder and has no use
 * for it on every call.
 */
export async function autoScreenshotTarget(label?: unknown): Promise<ScreenshotTarget> {
  const configured = process.env.MGBA_SCREENSHOT_DIR;
  const dir = configured || tmpdir();
  const prefix = configured ? (process.env.MGBA_SCREENSHOT_PREFIX ?? "") : `mgba-shot-${process.pid}-`;
  const key = `${dir}|${prefix}`;
  let next = counters.get(key);
  if (next === undefined) {
    next = 1;
    // A missing folder is left for the bridge to report when it tries to write there.
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      if (!name.startsWith(prefix) || !name.endsWith(".png")) continue;
      const digits = /^\d+/.exec(name.slice(prefix.length));
      if (digits) next = Math.max(next, Number(digits[0]) + 1);
    }
  }
  counters.set(key, next + 1);
  const clean = cleanLabel(label);
  const name = `${prefix}${String(next).padStart(4, "0")}${clean ? `_${clean}` : ""}.png`;
  return { path: join(dir, name), shown: name };
}

/**
 * The `screenshot` argument of mgba_press_sequence: `true` for a server-named file, a short
 * label for a server-named file carrying that label, or a PNG path (anything with a folder
 * separator or ending in .png) to choose the file yourself.
 */
export async function pressScreenshotTarget(spec: unknown): Promise<ScreenshotTarget | undefined> {
  if (spec === undefined || spec === false) return undefined;
  if (spec === true) return autoScreenshotTarget();
  if (typeof spec !== "string" || spec === "") {
    throw new Error("`screenshot` must be true, a short label, or a PNG path");
  }
  if (/[\\/]/.test(spec) || /\.png$/i.test(spec)) return { path: spec, shown: spec };
  return autoScreenshotTarget(spec);
}

/** Keep the saved screenshot untouched; enlarge only the inline presentation. */
export async function screenshotResult(path: string, shown: string = path, before = ""): Promise<CallToolResult> {
  const source = await readFile(path);
  const metadata = await sharp(source).metadata();
  if (metadata.format !== "png" || !metadata.width || !metadata.height) {
    throw new Error("The bridge screenshot must be a valid PNG.");
  }
  const width = metadata.width * 3;
  const height = metadata.height * 3;
  const presented = await sharp(source)
    .resize(width, height, { kernel: sharp.kernel.nearest })
    .png()
    .toBuffer();
  return {
    content: [
      { type: "text", text: `${before ? `${before} ` : ""}Screenshot: ${shown}` },
      { type: "image", mimeType: "image/png", data: presented.toString("base64") },
    ],
  };
}
