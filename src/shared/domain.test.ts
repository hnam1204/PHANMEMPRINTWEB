import { describe, expect, it } from "vitest";
import { allowedTransitions, canTransition, isJobStatus, isTerminalStatus } from "./domain";

describe("print job state machine", () => {
  it("permits only defined lifecycle transitions", () => {
    expect(canTransition("QUEUED", "CLAIMED")).toBe(true);
    expect(canTransition("CLAIMED", "PRINTING")).toBe(true);
    expect(canTransition("PRINTING", "UNCERTAIN")).toBe(true);
    expect(canTransition("UNCERTAIN", "COMPLETED")).toBe(true);
    expect(canTransition("COMPLETED", "QUEUED")).toBe(false);
    expect(canTransition("CANCELLED", "CLAIMED")).toBe(false);
  });

  it("allows a timed-out unprinted claim to return to the queue", () => {
    expect(allowedTransitions("CLAIMED")).toContain("QUEUED");
    expect(canTransition("PRINTING", "QUEUED")).toBe(false);
  });

  it("marks ambiguous spooler outcomes for operator resolution", () => {
    expect(canTransition("PRINTING", "UNCERTAIN")).toBe(true);
    expect(allowedTransitions("UNCERTAIN")).toEqual(["COMPLETED", "FAILED", "EXPIRED"]);
  });

  it("validates status values and identifies final states", () => {
    expect(isJobStatus("QUEUED")).toBe(true);
    expect(isJobStatus("SUCCESS")).toBe(false);
    expect(isTerminalStatus("COMPLETED")).toBe(true);
    expect(isTerminalStatus("FAILED")).toBe(false);
  });
});
