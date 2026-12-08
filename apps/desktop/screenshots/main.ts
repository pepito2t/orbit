import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { answer } from "./demo";

// The shots are in English whatever the machine's language; the capture script sets the rest.
localStorage.setItem("orbit.language", "en");
mockWindows("main");
mockIPC(answer, { shouldMockEvents: true });
await import("../src/index");
