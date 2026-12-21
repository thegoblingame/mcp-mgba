import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { registerTools } from "../dist/tools.js";
import { MgbaClient } from "../dist/mgba.js";
import { fakeBridge, mcpPair, DEFAULT } from "./helpers.mjs";

// A bridge whose `screenshot` really writes a 240x160 PNG, as mGBA does, so the
// inline image can be checked end to end.
async function setup(t, options) {
  const dir = await mkdtemp(join(tmpdir(), "mgba-press-shot-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const native = await sharp({ create: { width: 240, height: 160, channels: 3, background: { r: 10, g: 20, b: 30 } } }).png().toBuffer();
  const bridge = await fakeBridge(t, async request => {
    if (request.method === "screenshot") { await writeFile(request.params.path, native); return request.params.path; }
    return DEFAULT;
  }, options);
  const mgba = new MgbaClient("127.0.0.1", bridge.port);
  t.after(() => mgba.disconnect());
  const server = new Server({ name: "full", version: "1" }, { capabilities: { tools: {} } });
  registerTools(server, mgba);
  const client = await mcpPair(t, server);
  return { dir, bridge, client };
}

test("press_sequence with `screenshot` presses, waits for the queue to drain, then captures", async t => {
  const { dir, bridge, client } = await setup(t);
  const path = join(dir, "after.png");
  const result = await client.callTool({ name: "mgba_press_sequence", arguments: { presses: ["A", "Right"], screenshot: path } });
  assert.equal(result.isError, undefined);
  // One short line, then the picture. Default timing is a 3-frame hold and an 8-frame gap.
  assert.equal(result.content.length, 2);
  assert.equal(result.content[0].text, `Executed 2 press(es) over 22 frames. Screenshot: ${path}`);
  assert.equal(result.content[1].type, "image");
  const info = await sharp(Buffer.from(result.content[1].data, "base64")).metadata();
  assert.deepEqual([info.width, info.height], [720, 480]);
  // Order on the bridge: the presses, then at least one drain check, then the screenshot, last.
  const methods = bridge.calls.map(c => c.method);
  assert.equal(methods.indexOf("press_sequence"), 0);
  assert.ok(methods.indexOf("input_status") > 0);
  assert.equal(methods.at(-1), "screenshot");
  // `screenshot` is ours, not the bridge's: it must not be forwarded with the presses.
  assert.deepEqual(bridge.calls[0].params, { presses: ["A", "Right"], frames: 3, release_frames: 8 });
});

test("press_sequence without `screenshot` is unchanged and takes no picture", async t => {
  const { bridge, client } = await setup(t);
  const result = await client.callTool({ name: "mgba_press_sequence", arguments: { presses: ["B"] } });
  assert.deepEqual(result.content, [{ type: "text", text: "Executed 1 press(es) over 11 frames." }]);
  assert.equal(bridge.calls.some(c => c.method === "screenshot"), false);
});

test("`screenshot` with `wait` false is refused before any button is pressed", async t => {
  const { dir, bridge, client } = await setup(t);
  // Thrown like the file's other argument errors (e.g. mgba_save_state with neither slot nor path).
  await assert.rejects(
    client.callTool({ name: "mgba_press_sequence", arguments: { presses: ["A"], wait: false, screenshot: join(dir, "x.png") } }),
    /needs `wait` true/,
  );
  assert.equal(bridge.calls.length, 0);
});

test("a queue that never drains still returns the screenshot, with the pending warning first", async t => {
  const { dir, client } = await setup(t, { autoDrain: false });
  const path = join(dir, "stuck.png");
  const result = await client.callTool({ name: "mgba_press_sequence", arguments: { presses: ["A"], timeout_ms: 50, screenshot: path } });
  assert.match(result.content[0].text, /1 still pending after 50ms.* Screenshot: /);
  assert.equal(result.content[1].type, "image");
});

// The server's own screenshot folder and file-name prefix, as playthroughs/run.sh sets them.
function screenshotFolder(t, dir, prefix) {
  const before = { dir: process.env.MGBA_SCREENSHOT_DIR, prefix: process.env.MGBA_SCREENSHOT_PREFIX };
  process.env.MGBA_SCREENSHOT_DIR = dir;
  process.env.MGBA_SCREENSHOT_PREFIX = prefix;
  t.after(() => {
    if (before.dir === undefined) delete process.env.MGBA_SCREENSHOT_DIR; else process.env.MGBA_SCREENSHOT_DIR = before.dir;
    if (before.prefix === undefined) delete process.env.MGBA_SCREENSHOT_PREFIX; else process.env.MGBA_SCREENSHOT_PREFIX = before.prefix;
  });
}

test("`screenshot` true or a label lets the server name and number the file", async t => {
  const { dir, bridge, client } = await setup(t);
  screenshotFolder(t, dir, "s03_");
  const first = await client.callTool({ name: "mgba_press_sequence", arguments: { presses: ["A"], screenshot: true } });
  assert.equal(first.content[0].text, "Executed 1 press(es) over 11 frames. Screenshot: s03_0001.png");
  assert.equal(first.content[1].type, "image");
  const second = await client.callTool({ name: "mgba_press_sequence", arguments: { presses: ["A"], screenshot: "boss-forecast" } });
  assert.equal(second.content[0].text, "Executed 1 press(es) over 11 frames. Screenshot: s03_0002_boss-forecast.png");
  // mgba_screenshot shares the numbering. A label cannot leave the folder or break the name.
  const third = await client.callTool({ name: "mgba_screenshot", arguments: { label: "../../Hector's menu!" } });
  assert.deepEqual(third.content.map(c => c.type), ["text", "image"]);
  assert.equal(third.content[0].text, "Screenshot: s03_0003_Hector-s-menu.png");
  const fourth = await client.callTool({ name: "mgba_screenshot", arguments: {} });
  assert.equal(fourth.content[0].text, "Screenshot: s03_0004.png");
  assert.deepEqual((await readdir(dir)).sort(), ["s03_0001.png", "s03_0002_boss-forecast.png", "s03_0003_Hector-s-menu.png", "s03_0004.png"]);
  assert.deepEqual(bridge.calls.filter(c => c.method === "screenshot").map(c => c.params.path), [
    join(dir, "s03_0001.png"), join(dir, "s03_0002_boss-forecast.png"), join(dir, "s03_0003_Hector-s-menu.png"), join(dir, "s03_0004.png"),
  ]);
});

test("numbering carries on after the pictures already in the folder, per prefix", async t => {
  const { dir, client } = await setup(t);
  screenshotFolder(t, dir, "s04_");
  for (const name of ["s04_0007_ep.png", "s04_0003.png", "s03_0042.png", "s04_notes.txt"]) await writeFile(join(dir, name), "x");
  const result = await client.callTool({ name: "mgba_press_sequence", arguments: { presses: ["A"], screenshot: true } });
  assert.match(result.content[0].text, / Screenshot: s04_0008\.png$/);
});

test("mgba_screenshot with a path still saves there, and reports the path", async t => {
  const { dir, client } = await setup(t);
  screenshotFolder(t, dir, "s05_");
  const path = join(dir, "chosen.png");
  const result = await client.callTool({ name: "mgba_screenshot", arguments: { path, label: "ignored" } });
  assert.equal(result.content[0].text, `Screenshot: ${path}`);
  assert.deepEqual(await readdir(dir), ["chosen.png"]);
});

test("\"A:40\" is A followed by a 40-frame wait; other entries reach the bridge untouched", async t => {
  const { bridge, client } = await setup(t);
  const result = await client.callTool({ name: "mgba_press_sequence", arguments: { presses: ["A:40", "Down", { buttons: ["B"], frames: 2 }, "Start:600"], frames: 2, release_frames: 10 } });
  // (2+40) + (2+10) + (2+10) + (2+600)
  assert.deepEqual(result.content, [{ type: "text", text: "Executed 4 press(es) over 668 frames." }]);
  assert.deepEqual(bridge.calls[0].params, {
    presses: [{ buttons: ["A"], release_frames: 40 }, "Down", { buttons: ["B"], frames: 2 }, { buttons: ["Start"], release_frames: 600 }],
    frames: 2, release_frames: 10,
  });
});

test("a malformed compact entry is refused before any button is pressed", async t => {
  const { dir, bridge, client } = await setup(t);
  for (const bad of ["A:0", "A:", "A:4x", "X:5", "a:5", "A:5:6", "A+B:5", ":5"]) {
    await assert.rejects(
      client.callTool({ name: "mgba_press_sequence", arguments: { presses: ["A", bad], screenshot: true } }),
      /Nothing was pressed/, bad,
    );
  }
  assert.equal(bridge.calls.length, 0);
  // A refused call does not use up a screenshot number.
  screenshotFolder(t, dir, "s06_");
  await assert.rejects(client.callTool({ name: "mgba_press_sequence", arguments: { presses: ["A:x"], screenshot: true } }), /Nothing was pressed/);
  const result = await client.callTool({ name: "mgba_press_sequence", arguments: { presses: ["A"], screenshot: true } });
  assert.match(result.content[0].text, / Screenshot: s06_0001\.png$/);
});
