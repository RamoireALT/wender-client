// WENDER Data: prints your own health, armor and held-item durability to the content log.
// WENDER Client reads the line "WENDERDATA|..." from the log file. Only reads YOUR data.
import { world, system, EquipmentSlot } from "@minecraft/server";

const SLOTS = [EquipmentSlot.Head, EquipmentSlot.Chest, EquipmentSlot.Legs, EquipmentSlot.Feet, EquipmentSlot.Mainhand];

function dur(item) {
  if (!item) return "-1,-1";
  const d = item.getComponent("minecraft:durability");
  if (!d) return "-1,-1";
  return `${d.maxDurability - d.damage},${d.maxDurability}`;
}

let last = "";
let tick = 0;
system.runInterval(() => {
  tick++;
  const p = world.getAllPlayers()[0];
  if (!p) return;
  let hp = -1, max = 20;
  const h = p.getComponent("minecraft:health");
  if (h) { hp = Math.ceil(h.currentValue); max = Math.ceil(h.effectiveMax); }
  const eq = p.getComponent("minecraft:equippable");
  const parts = SLOTS.map((s) => dur(eq ? eq.getEquipment(s) : undefined));
  const line = `WENDERDATA|${hp}|${max}|${parts.join("|")}`;
  if (line !== last || tick % 8 === 0) {   // on change, plus a heartbeat every ~2 s
    console.log(line);
    last = line;
  }
}, 5);
