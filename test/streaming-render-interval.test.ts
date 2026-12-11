import { assert } from "chai";
import { getStreamingRenderInterval } from "../src/modules/ui/chat-panel/streamingRenderInterval.ts";

describe("streaming render budget", function () {
  it("paints cheaply appended text at the same cadence throughout a reply", function () {
    assert.equal(getStreamingRenderInterval(0), 40);
    assert.equal(getStreamingRenderInterval(12), 40);
  });

  it("allows expensive renders to settle without indefinitely delaying updates", function () {
    assert.equal(getStreamingRenderInterval(20), 60);
    assert.equal(getStreamingRenderInterval(200), 600);
    assert.equal(getStreamingRenderInterval(2000), 1000);
  });
});
