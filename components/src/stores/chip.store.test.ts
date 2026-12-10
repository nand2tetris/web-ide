import {
  FileSystem,
  ObjectFileSystemAdapter,
} from "@davidsouther/jiffies/fs.ts";
import { isOk } from "@davidsouther/jiffies/result.ts";
import * as not from "@nand2tetris/projects/project_01/01_not.js";
import * as xor from "@nand2tetris/projects/project_01/04_xor.js";
import { HDL } from "@nand2tetris/simulator/languages/hdl.js";
import { produce } from "immer";
import { MutableRefObject } from "react";
import { cleanState } from "../clean_state.js";
import { ImmPin } from "../pinout.js";
import {
  ChipStoreDispatch,
  convertToBuiltin,
  makeChipStore,
} from "./chip.store.js";

function testChipStore(
  fs: Record<string, string> = {
    "projects/01/Not.hdl": not.hdl,
    "projects/01/Not.tst": not.tst,
    "projects/01/Not.cmp": not.cmp,
  },
  storage: Record<string, string> = {},
) {
  const dispatch: MutableRefObject<ChipStoreDispatch> = { current: vi.fn() };

  const setStatus = vi.fn();

  const { initialState, actions, reducers } = makeChipStore(
    new FileSystem(new ObjectFileSystemAdapter(fs)),
    setStatus,
    storage,
    dispatch,
    false,
  );
  const store = { state: initialState, actions, reducers, dispatch, setStatus };
  dispatch.current = vi.fn().mockImplementation(
    // biome-ignore lint/suspicious/noExplicitAny: covariants are hard
    (command: { action: keyof typeof reducers; payload: any }) => {
      store.state = produce(store.state, (draft: typeof initialState) => {
        reducers[command.action](draft, command.payload);
      });
    },
  );

  return store;
}

describe("ChipStore", () => {
  describe("initialization", () => {
    it("loads chip", async () => {
      const store = testChipStore({
        "projects/01/Not.hdl": not.hdl,
        "projects/01/Not.tst": not.tst,
        "projects/01/Not.cmp": not.cmp,
      });

      await store.actions.initialize();
      await store.actions.loadChip("projects/01/Not.hdl");

      expect(store.state.controls.project).toBe("01");
      expect(store.state.controls.chipName).toBe("Not");
      expect(store.state.files.hdl).toBe(not.hdl);
      expect(store.state.files.tst).toBe(not.tst);
      expect(store.state.files.cmp).toBe("");
      expect(store.state.files.out).toBe("");
    });

    it("keeps the auto-loaded chip selected after initialize", async () => {
      const store = testChipStore({
        "projects/01/Not.hdl": not.hdl,
        "projects/01/Not.tst": not.tst,
        "projects/01/Not.cmp": not.cmp,
      });

      await store.actions.initialize();

      expect(store.state.controls.project).toBe("01");
      expect(store.state.controls.chipName).not.toBe("");
      expect(store.state.controls.chips.length).toBeGreaterThan(0);
    });

    it("clears chip name when no projects are present", async () => {
      const store = testChipStore({
        "projects/README.md": "no chips here",
      });

      await store.actions.initialize();

      expect(store.state.controls.chipName).toBe("");
      expect(store.state.controls.chips).toEqual([]);
    });
  });

  describe("convertToBuiltin", () => {
    it("generates valid BUILTIN HDL", () => {
      const builtin = convertToBuiltin("Not", not.hdl);

      expect(builtin).toContain("BUILTIN Not;");
      expect(isOk(HDL.parse(builtin))).toBe(true);
    });
  });

  describe("behavior", () => {
    const state = cleanState(async () => {
      const store = testChipStore({
        "projects/01/Not.hdl": not.hdl,
        "projects/01/Not.tst": not.tst,
        "projects/01/Not.cmp": not.cmp,
      });
      await store.actions.initialize();
      await store.actions.loadChip("projects/01/Not.hdl");
      return { store };
    }, beforeEach);

    it.todo("loads projects and chips");

    it("toggles bits", async () => {
      state.store.actions.toggle(state.store.state.sim.chip[0].in(), 0);
      expect(state.store.state.sim.chip[0].in().busVoltage).toBe(1);
      expect(state.store.dispatch.current).toHaveBeenCalledWith({
        action: "updateChip",
        payload: { pending: true },
      });
      expect(state.store.state.sim.pending).toBe(true);

      state.store.actions.eval();
      expect(state.store.dispatch.current).toHaveBeenCalledWith({
        action: "updateChip",
        payload: { pending: false },
      });
      expect(state.store.state.sim.pending).toBe(false);
      expect(state.store.state.sim.chip[0].out().busVoltage).toBe(0);
    });
  });

  describe("builtin", () => {
    const broken = xor.hdl.replace("PARTS:", "");

    const state = cleanState(async () => {
      const store = testChipStore({
        "projects/01/Xor.hdl": broken,
        "projects/01/Xor.tst": xor.tst,
        "projects/01/Xor.cmp": xor.cmp,
      });
      await store.actions.initialize();
      await store.actions.loadChip("projects/01/Xor.hdl");
      return { store };
    }, beforeEach);

    it("shows the original chip", async () => {
      await state.store.actions.toggleBuiltin();
      expect(state.store.state.files.hdl).toBe(
        convertToBuiltin("Xor", xor.hdl),
      );
    });

    it("clears errors", async () => {
      await state.store.actions.toggleBuiltin();
      expect(state.store.setStatus).toHaveBeenLastCalledWith("");
      expect(state.store.state.controls.error).toBeUndefined();
    });

    it("restores the user's hdl", async () => {
      await state.store.actions.toggleBuiltin();
      await state.store.actions.toggleBuiltin();
      expect(state.store.state.files.hdl).toBe(broken);
    });
  });

  describe("execution", () => {
    const state = cleanState(async () => {
      const store = testChipStore({
        "projects/01/Not.hdl": not.hdl,
        "projects/01/Not.tst": not.tst,
        "projects/01/Not.cmp": not.cmp,
      });
      await store.actions.initialize();
      await store.actions.loadChip("projects/01/Not.hdl");
      return { store };
    }, beforeEach);

    it.todo("compiles chips");

    it("steps tests", async () => {
      const bits = (pins: ImmPin[]) =>
        pins.map((pin) => pin.bits.map((bit) => bit[1]));

      expect(bits(state.store.state.sim.inPins)).toEqual([[0]]);
      expect(bits(state.store.state.sim.outPins)).toEqual([[0]]);

      await state.store.actions.toggleBuiltin();

      expect(bits(state.store.state.sim.inPins)).toEqual([[0]]);
      expect(bits(state.store.state.sim.outPins)).toEqual([[1]]);

      await state.store.actions.stepTest(); // Load, Compare To and Output List

      await state.store.actions.stepTest(); // Set in 0
      expect(bits(state.store.state.sim.inPins)).toEqual([[0]]);
      expect(bits(state.store.state.sim.outPins)).toEqual([[1]]);

      await state.store.actions.stepTest(); // Set in 1
      expect(bits(state.store.state.sim.inPins)).toEqual([[1]]);
      expect(bits(state.store.state.sim.outPins)).toEqual([[0]]);

      await state.store.actions.stepTest(); // No change (after end)
      expect(bits(state.store.state.sim.inPins)).toEqual([[1]]);
      expect(bits(state.store.state.sim.outPins)).toEqual([[0]]);
    });

    it("starts the cursor on the first instruction", () => {
      expect(state.store.state.files.tst).toBe(not.tst);
      expect(state.store.state.controls.span).toEqual({
        start: 156,
        end: 209,
        line: 6,
      });
    });

    it("leaves the cursor on the final character", async () => {
      // Not.tst has 3 commands
      await state.store.actions.stepTest();
      await state.store.actions.stepTest();
      await state.store.actions.stepTest();

      // Past the end of the test
      await state.store.actions.stepTest();

      expect(state.store.state.controls.span).toEqual({
        start: 258,
        end: 259,
        line: 16,
      });
    });
  });
});
