import { afterEach, expect, test } from "bun:test";
import { createManualClock } from "@glasshome/widget-contract/clock";
import { HUB_DEADLINE_MS, HubTimeout, hubFetch } from "./hub-fetch";

let server: ReturnType<typeof Bun.serve> | undefined;

afterEach(async () => {
  await server?.stop(true);
  server = undefined;
});

test("a Hub that never answers ends in a HubTimeout naming the step", async () => {
  server = Bun.serve({
    port: 0,
    fetch: (req) =>
      new Promise<Response>((resolve) =>
        req.signal.addEventListener("abort", () => resolve(new Response(null, { status: 499 }))),
      ),
  });
  const clock = createManualClock();
  const call = hubFetch("asking to publish", `http://localhost:${server.port}/x`, {}, clock);
  const failed = call.catch((err: unknown) => err);
  await clock.advance(HUB_DEADLINE_MS);
  const err = await failed;
  expect(err).toBeInstanceOf(HubTimeout);
  expect((err as HubTimeout).step).toBe("asking to publish");
});

test("a Hub that answers the headers and stalls the body is cut off too", async () => {
  const bodyStarted = Promise.withResolvers<void>();
  server = Bun.serve({
    port: 0,
    fetch: () =>
      new Response(
        new ReadableStream({
          start: (controller) => controller.enqueue(new Uint8Array([1])),
          pull: () => bodyStarted.resolve(),
        }),
      ),
  });
  const clock = createManualClock();
  const failed = hubFetch("uploading files", `http://localhost:${server.port}/x`, {}, clock).catch(
    (err: unknown) => err,
  );
  await bodyStarted.promise;
  await clock.advance(HUB_DEADLINE_MS);
  expect(await failed).toBeInstanceOf(HubTimeout);
});

test("an answer in time is returned with its body", async () => {
  server = Bun.serve({ port: 0, fetch: () => new Response("hi", { status: 201 }) });
  const clock = createManualClock();
  const reply = await hubFetch("x", `http://localhost:${server.port}/x`, {}, clock);
  expect(reply).toMatchObject({ ok: true, status: 201, text: "hi" });
  expect(clock.pending()).toBe(0);
});
