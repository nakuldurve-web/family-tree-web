// Type-only shim (a global script, not a module; no runtime effect).
//
// @cloudflare/workers-types declares the Web Crypto global as `declare const
// crypto: Crypto`, so `globalThis.crypto` does not type-check, although the
// runtime has it. Shared packages (@ft/tree-engine, @ft/sync) call
// `globalThis.crypto.randomUUID()`, and they are compiled as part of this
// program. Declaring it as a `var` here (a root file, merged before the
// workers types, whose conflicting `const` is in a skipped .d.ts) makes it a
// property of globalThis with the same type. Remove once those packages use
// the bare `crypto` global.
declare var crypto: Crypto;
