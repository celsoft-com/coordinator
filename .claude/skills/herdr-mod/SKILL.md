---
name: herdr-mod
description: "MUST READ before writing or debugging code in this repo's Herdr mods (app/mods). What a Herdr mod is, how Herdr runs it, and what to watch out for: the reloads and redraws that make the app flash, and the runtime's limits."
---

# Working on a Herdr mod

## What it is

A Herdr mod is a folder of JavaScript the Herdr app loads and runs. Herdr shows it in many places at once (the panel,
each view, each dialog), each a copy of the mod, all running from one loaded module. Herdr's own reference is
`AGENTS.md` and `herdr.d.ts` in herdrdev/herdr-app's `defaults/`; read its changelog after an update.

## What to watch out for

1. **The user's app is on another computer.** You can't see it. Ask the user to run what you need there, each command
   ending in `| pbcopy`, and to run `herdr-app check` on the mod after a change.
2. **Any change in the mod's folder reloads it,** times and permissions included, restarting every copy. Anything a copy
   does as it starts runs again on every reload; if it changes that folder, the app reloads in a loop and flashes.
   To avoid it:
   1. **Nothing a copy does as it starts changes the mod's folder.** A new version is installed only when the version
      differs.
   2. **Copying into the folder leaves unchanged files untouched,** times and permissions included. Some tools reset
      them on every run, such as macOS's rsync with `-a`.
3. **A shared write redraws every copy,** even when the value is the same. Write only what changed.
4. **Module state is shared by every copy.** One loaded module serves them all; keep one of anything that should be
   one.
5. **Herdr writes into the mod's folder** (`jsconfig.json`, typings) as it loads it. Leave them alone.
6. **Layouts are the user's.** Herdr writes them; a mod never replaces one.
7. **The runtime isn't Node or a browser:** no `setTimeout` (use the view's timer), no rename in its fs, and a limit
   on outstanding host calls.
8. **A lazy list's rows take no handlers.** `uniform_list`, `list` and the virtual lists run their item renderer during
   layout, where Herdr refuses `on_click` and every other handler (and `cx.notify()`); the renderer throws, Herdr only
   logs it, and the list draws no rows at all. Register `on_item_click` on the list itself, and read the row from its
   key. The tests' fake of gpui-kit refuses them the same way.
9. **A watched folder reports every change in it,** your own writes included. Act only on the files you mean.
10. **A draw has 50ms.** Herdr's QuickJS interrupts a render or layout past 50ms of wall clock (host calls and
    garbage collection included; an event handler or task gets 500ms), with an error nothing catches (`errors.js`
    reports it as `interrupted`). QuickJS runs far slower than Node, so a draw that takes a millisecond under test is
    near the limit there. A draw works out only what it shows (an issue by `issueOf`, never every issue), and what it
    counts once per State (a `WeakMap` on State), never on every draw, and a count works out none of what it counts (`derive.js` `openIssueCount`, never `repoIssuesOf(...).length`). What costs most (a slot's resolved Runbook,
    `treeOf`) is kept until what it's made from changes, since State keeps what an Event doesn't touch. And what a view
    draws from State that still costs (every slot's Runbook, the user's messages) is worked out as State arrives
    (`hub-state.js` `prepare`, in the task bringing it, which has 500ms), so the draw after an Event only lays out.
11. **No field state is made while drawing.** Herdr refuses `EditorState.new` inside `render`: make it in the view's
    constructor, a click, or `follow`'s `changed`, keep it on the view, and release it when it's done. The tests' fake
    refuses it the same way while a view draws (`feature-helpers.js` `whileDrawing`).
12. **A host call belongs to the view that started it.** When that view closes (a dialog shut, the panel's view
    replaced), Herdr never settles its promise (`fetch`, `cx.spawn`'s work: its task's owner is gone), so nothing waits
    on one for anything another view needs. `hub-state.js` asks again from another view once the asker's timer stops.
    A promise job a copy's `init` leaves runs under whichever copy runs next, so a host call made there can belong to a
    popup closing as this one opens, and is lost with it. So `main.js` gives a copy, as it's made, a `cx` whose `spawn`
    starts from a timer of its own (`making`); a test opens a popup so with `feature-helpers.js` `openedAsAnotherCloses`.
13. **A copy's props are read as it's made.** A task that settles after Mod sync reloaded the mod reads no overlay from
    `props()` (Herdr made the copy anew), so `closeOverlay(props().overlay)` then throws and the dialog stays open after
    its work is done. Each dialog keeps `this.overlay` from its constructor and closes that (`overlay-close.test.js`
    holds it), and keeps from before an await whatever else of its props it needs after.
14. **A reload keeps the old load's modules.** Every mod of a window shares one script engine (256 MB), which frees a
    reloaded load's modules only with the whole engine, so whatever a module holds at its top level (State, caches,
    views) outlives the reload until Herdr starts a fresh engine (only at a reload while it's nearly full). Each load
    retires the one before it as it starts, letting go of what's big (`hub-state.js`, through the engine's one global
    object, the only thing both loads reach), and `mod-memory.test.js` measures what each reload
    leaves behind.
