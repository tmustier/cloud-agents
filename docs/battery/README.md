# What the page costs a phone's battery

Thomas, 30 December 2026: "I suspect our application may be using a lot of battery on mobile. please can we figure it out
empirically and decide what to do?" This is what was measured that day and the next, how, and how to measure again.

## The answer

- **Where no cloud moves, the page rests.** Settings, Cost, Scheduled and a finished chat draw no pictures at rest, and a page
  that is put away does nothing at all: no timer, no request, no drawing.
- **The one thing that never rests is the clouds' motion.** Wherever a working cloud is in view (Focus, the working rows of
  Threads, the chat of an agent at work) Chrome draws 60 pictures a second, for as long as it shows. Blinks and waves, which
  come "now and then", run about half the time when several clouds show.
- **In processor energy that is about 25 mW**, measured on an Apple M3 Pro running iOS's own WebKit and compositor in an
  iPhone simulator: 25–30 mW with clouds moving against 2–8 mW without. An iPhone 16 Pro playing video draws about 0.5 W
  in all (Apple: up to 27 hours on a battery of about 14 Wh), so this part is some 5% of a phone with its screen on, or
  half a battery point over three hours in the app.
- **What the graphics chip and the screen add was not measured**, as only the phone itself can. An animation keeps both
  from resting. If they cost three times what the processor does, all of it is about 100 mW: two battery points over
  three hours.
- **Since 31 December the clouds rest between their acts** (`web/cloud-acts.ts`): a cloud at work holds its three
  balls, and every 11 s or so juggles them for 4, as all other clouds blink, wave, breathe and drift in those same
  seconds. Nothing of theirs is animated in between, so that the compositor rests. See "The clouds' acts" below for what
  that saved.
- **What drains his battery is mostly the time**: on 30 December the app was in front for 2 h 49 min within four hours.

## What was measured, and where

| | What | Tells |
|---|---|---|
| Thomas's iPhone 16 Pro | `app_events` of 30 December (the page's own record) | 169 minutes in front in 56 stretches; 42% in chats, 31% in Focus, 12% in Threads; 33 requests a minute, 14 of them the list |
| Chrome, cloud sandbox | `npm run page:cost -- --many 900`, with `drawn/s` and `all cpu` | Which screens draw at rest, and that a page put away (`--hidden`) or set to reduce motion (`--reduced`) does not |
| iPhone 17 Pro simulator, iOS 26.2, on his MacBook Pro (M3 Pro), without a window | `ri_energy_nj` of `proc_pid_rusage` for WebContent, WebKit's GPU process, Networking, MobileSafari, backboardd and SpringBoard | CPU energy of iOS's own WebKit and compositor per screen and way of moving, 3 to 11 windows of 40 s each |
| Playwright's WebKit in a window on that Mac | The same for its processes, and WindowServer's CPU from `top` | The same on macOS's compositor and a real 120 Hz screen |

Neither a simulator nor a Mac says what an iPhone's graphics chip and screen draw. `powermetrics` needs the Mac's password.

### Chrome: pictures drawn a second at rest, with 900 agents of which 34 work

| Screen | As released | Loops paused, blinks and waves kept | Reduced motion |
|---|---|---|---|
| A page that is not ours | 0 | | |
| Settings, a finished chat | 0 | | |
| Chat of an agent at work | 60 | 23 | 1 |
| Focus | 60 | 11 | 0 |
| Threads, top (no working row in view) | 34 | | 0 |
| Threads, working rows in view | 60 | 12 | 0 |

With only one cloud juggling: still 60. The page's main thread is busy 4 to 28 ms a second throughout, which is why
`busy ms/s` alone did not show this.

### iPhone simulator: CPU energy of the page's processes, mW, median [lowest–highest]

| Screen | As released | No animation at all | Loops paused | Loops only, no blink or wave | Blinks and waves only |
|---|---|---|---|---|---|
| A page that is not ours | 0.6 [0.2–4.2] | | | | |
| Settings | 3.0 [2.7–8.0] | 3.3 | | | |
| Finished chat | 8.7 [5.9–14.1] | | | | |
| Chat of an agent at work | 28.5 [25.8–34.4] | 8.2 | 26.8 | | |
| Focus | 25.1 [18.8–28.9] | 2.3 | 22.9 | | 17.0 |
| Threads, top | 28.9 [24.9–29.5] | 3.3 | 7.1 | 12.9 | 21.0 |
| Threads, working rows | 30.1 [20.9–35.1] | 4.7 | 22.3 | 19.9 | 14.8 |

Two windows of one condition differ by 3 to 5 mW. Nearly all of the difference between the columns is `backboardd`, iOS's
compositor: 15 to 19 mW with an animation, none without.

What follows from it:

- **How much moves hardly matters.** One juggling cloud costs what three rows or Focus do; only one of several juggling
  (34.7 mW) saves nothing.
- **A paused loop in view costs like a running one** in the simulator; only an animation that is not there rests. In the
  Mac's own WebKit a paused loop rests (3.0 mW against 14.8 running). Which of the two an iPhone follows is not known.
- **A loop out of sight in a scrolled list costs about half** (12.9 against 3.3 mW). Pausing it there once it is out of
  sight did not help (15.5). With no loop at all until its cloud shows it is 4.8, and 5.6 after the rows were seen and
  scrolled away again, while rows in sight stay as they were (21.5). Hence `web/in-sight.ts`.
- **A list that is covered and hidden costs nothing** (a finished chat: the compositor at none).
- **Blinks and waves cost about as much as the juggling**, 11 to 18 mW above the floor.
- **The same motion in ten jumps a second** costs more in the simulator (33 to 37 mW, as WebKit then moves it itself) and
  halves WindowServer's work on the Mac. Not to be counted on either way.
- **Between two bouts the compositor rests at once**: readings of 5 s alternate between about 40 and 3 to 6 mW. The bouts
  tried there replayed every animation of the page at each start, so what well-made bouts cost is not measured.

### The clouds' acts: the same simulator, 60 s windows, three rounds, median [lowest–highest]

Chrome draws 25 pictures a second in Focus and in a chat at work where it drew 60, and 16 at the top of Threads where it
drew 34.

| Screen | Juggling without end (`9948ccd2`) | Acts, as first built (`92c245d9`) | The same without any blink | No animation at all |
|---|---|---|---|---|
| Chat of an agent at work | 29.4 [28.7–33.4] | 18.9 [18.1–27.5] | 17.2 [16.7–21.5] | 8.7 [7.8–11.1] |
| Focus | 27.8 [27.6–30.2] | 23.4 [21.8–28.3] | 17.8 [15.4–24.0] | 3.9 [3.6–4.5] |
| Threads, working rows | 32.8 [24.7–35.4] | 28.7 [28.4–28.8] | 21.4 [19.8–24.9] | 6.4 [6.1–7.5] |

- **The compositor rests within about a second of an act ending.** Read every 1.1 s, `backboardd` is at about 20 mW for
  four readings, at 8 to 12 for one, and at 0 to 3 until the next act. Over a minute it halves on every screen (18–21 mW
  to 8–11).
- **The blink half way through a rest does not keep it awake**: it shows as one reading of 4 to 8 mW.
- **What an act starts and ends costs the browser more than a loop that never ends**: WebContent, WebKit's GPU process and
  Safari together rose from about 12 to 17.5 mW on Threads and from 6 to 11.6 on Focus, with readings of 26 to 40 mW of
  WebContent where each act ends. With one cloud, in a chat, they stayed level.

### The Mac's own WebKit: CPU energy of the browser, mW, and WindowServer's share of a core

| Screen | As released | No animation | Loops paused | One cloud | Ten jumps a second |
|---|---|---|---|---|---|
| A page that is not ours | 0.1 · 8% | | | | |
| Chat of an agent at work | 15.2 · 28% | | 6.4 · 8% | | |
| Focus | 13.8 · 31% | 2.7 · 8% | 3.3 · 7% | | 11.6 · 16% |
| Threads, working rows | 14.8 · 27% | 2.2 · 8% | 3.0 · 7% | 13.0 · 27% | 13.5 · 14% |

## Measuring again

- `npm run page:cost -- --many 900 [--hidden] [--reduced]` for any screen, in Chrome: `drawn/s` and `all cpu` are the
  columns to watch; a screen without motion should show 0 and about what a page that is not ours does.
- Branch [`battery`](https://github.com/tmustier/cloud-agents/tree/battery/.battery) has the rest, with every sample:
  - `variants.mjs` and `make-head.mjs`: with `PREVIEW_HEAD=.battery/head.html`, the address alone puts the preview in a
    screen and a way of moving (`/focus?c=threads-working-rows-off`), for a browser that nothing can script.
  - `mac/`: `sim.py` and `rusage.py` for the simulator, `mac.mjs` for the window, `table.py` for the tables, and a README.
  - `tour-server.mjs` and `tour.html`: a page that steps a real phone through the conditions by itself and notes when each
    began, for Xcode's Power Profiler to record meanwhile (`xcrun xctrace record --template 'Power Profiler' --device …`).
    That template records only from a real device, and it was not tried: the phone was not reachable.
  - `clouds.html`: the working cloud moving in each way that was considered.
