// @vitest-environment jsdom
/**
 * The nesting and truck buttons are on screen before their plugins have started. A click in that first second must
 * open the panel a moment later, not vanish; a command that really does not exist must still say so.
 */
import { expect, it, vi } from "vitest";
import type { PluginManifest } from "@sketchor/core";
import type { PluginHost } from "./PluginHost";
import { registerContributions, runCommand, unregisterContributions, whileStarting } from "./registries";

const manifest = (id: string) => ({ id, name: id, version: "1.0.0", contributes: { commands: [{ id: `${id}.open`, title: "Open" }] } }) as unknown as PluginManifest;
const host = () => ({ invoke: vi.fn(async () => undefined) }) as unknown as PluginHost & { invoke: ReturnType<typeof vi.fn> };

it("a command asked for while plugins start runs as soon as its own plugin is in", async () => {
  whileStarting(new Promise(() => undefined)); // another plugin never finishes
  const other = host();
  const nest = host();
  const ran = runCommand("nest.open");
  registerContributions(other, manifest("other"));
  await Promise.resolve();
  expect(nest.invoke).not.toHaveBeenCalled();
  registerContributions(nest, manifest("nest"));
  await ran;
  expect(nest.invoke).toHaveBeenCalledWith("command", "nest.open", undefined);
  expect(other.invoke).not.toHaveBeenCalled();
  unregisterContributions("nest");
});

it("a command nobody brings fails once the plugins have started, even if starting failed", async () => {
  let fail!: (e: Error) => void;
  whileStarting(new Promise((_, no) => (fail = no)));
  const ran = runCommand("nest.open");
  fail(new Error("boom"));
  await expect(ran).rejects.toThrow(/No such command/);
  await expect(runCommand("nest.open")).rejects.toThrow(/No such command/);
});
