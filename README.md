# RallyCam

A web app that keeps table tennis score using your phone's camera. It watches
where the ball bounces and gives each point under the official rules. It is
plain HTML and JavaScript with no build step and no paid services. It works
offline after the first load, and you can add it to your home screen instead
of installing it from the App Store.

## What it does

- **Automatic scoring.** It tracks the ball, finds each bounce on the table and
  works out who won the point:
  - a bounce on your own side twice, or into the net, loses you the point;
  - if your shot doesn't land on the other side in time (missed, long, wide,
    net), you lose the point;
  - a serve has to bounce on the server's side first and then on the
    receiver's. Dribbling the ball before serving and sending it back across
    the table between points are ignored.

  In the simulation it gives about 99 points in 100 to the right player in
  good light, and fewer in a dim room. See
  [How well it scores](#how-well-it-scores).
- **Official rules** (ITTF): games to 11, win by 2. Serve changes every 2
  points, then every point from 10–10. Ends change after each game and at 5
  in the last game. Doubles uses the full service order, changes the receiving
  order in the last game, and can check that serves go right half to right
  half. Matches can be 1 game or best of 3, 5 or 7. 21-point games are there
  as a casual option.
- **Rally mode.** For practice, choose **Play: Rally** in setup. There are
  no games and no end: each player's points keep counting, and the score
  isn't called out. The serve still changes every 2 points, and the board
  shows the longest rally so far.
- **Any ball or table colour.** Tap the table and the app finds its edges, or
  tap its 4 corners yourself for a more accurate shot map. Tap the ball, or
  choose white or orange. It warns you if the ball and table colours are too
  close.
- **Small rooms.** If the phone can't go far enough back to see the whole
  table, the app works out where its ends are from the edges it can see. You
  can also put a corner past the edge of the picture, or switch to the
  phone's 0.5× lens. Changes to the table can be undone, even after you close
  setup. See [When the whole table doesn't fit](#when-the-whole-table-doesnt-fit).
- **Shot map and rally length.** Shows where every shot landed on a top-down
  view of the table, and how many shots each rally had.
- **Spin estimate.** Estimates the topspin or backspin on each shot that
  lands, from how the ball flies and bounces. It needs a camera running at
  about 60 frames a second, and it is always labelled as an estimate.
- **Score calling.** Optionally reads out the score, with the server's score
  first.
- **Manual fixes.** Tap a score to add a point, or use **Undo** and **Let**.
  **Auto** switches automatic scoring off if you only want a scoreboard.
- **Demo mode.** A simulated table runs through the real camera pipeline, so
  you can try it without a table. A badge counts how many of the app's calls
  match the simulation.
- **Recorded video.** Run a video of a real rally through the app to test it or
  adjust the settings.

## Scoreboard

The play screen is a flip scoreboard like the ones beside club tables: a blue
stand with white cards hanging on red rings. Each player's points are on a
big card at their own end of the board (the same side as in the camera
picture), with their name under it: a red dot for player A, black for player
B. The games won are on the small cards with red numbers between them.

- When a point is scored, the front card lifts up and over the rings to the
  back, showing the next number. **Undo** brings the card back over the top.
- After a game, the winning score stays up and the games card turns over.
  When the next game starts, the cards flip back to 0, then the two sides of
  the board swap over if the players change ends.
- Under each name: who is serving (and which of their two serves it is), game
  point and match point. Between the cards: the game number and deuce.
- The bar along the bottom says what the app is waiting for. After each point
  it says who won it and why, and how many shots the rally had.
- Slates mark the end of a game, the end of the match and changes of end.
- Tap a big card to give that player a point by hand.
- **Camera** shows the camera picture instead, with the score down each side
  of it (above it with the phone upright), so nothing covers the picture.
  **Scoreboard** goes back. The app remembers which one you used.
- With the phone upright, the games hang under the big cards so the cards can
  be bigger. Sideways they are bigger still.
- With Reduce Motion turned on in the phone's settings, the numbers change
  without the flip or slide animations.

In Rally mode the games cards, game point tags and slates go away. The board
says "Rally mode" with the longest rally so far, and the numbers shrink to fit
when a score passes 99. **Undo** takes back a point and the longest rally with
it. Leaving keeps the score: the setup screen offers to resume it.

The typeface (Archivo) loads from Google Fonts the first time the app opens
online, then stays cached for offline use.

## Instant replay

After each point, the **Replay** key in the bar along the bottom turns white
with an orange ball on it. The slates at the end of a game, a change of ends
and the end of the match also have **Watch the replay**. The replay fills the
screen. Who won the point, the shot map and the spin estimate are in a panel
beside the video (under it with the phone upright). Nothing is drawn over the
picture except the ball's path.

- The replay starts at ½ speed. Switch between **1×**, **½×** and **¼×**; the
  app remembers your choice for the next replay.
- Drag along the bar at the bottom to scrub. Marks on the bar show bounces
  (orange for good ones, red for the bounce that lost the point or one off
  the table) and the moment the point was given (the tall line). Short white
  marks are bat hits and bounces that weren't part of the rally.
- The ball's path is drawn over the video as it plays. The last 1.6 seconds
  are bright and older path fades. Each landing is numbered by shot: 1 is the
  serve, 2 the return, and so on. The serve's first bounce, on the server's
  own side, is an orange ring. The bounce that lost the point is red with a
  cross. Small white circles are bounces that weren't part of the rally, like
  bouncing the ball before serving.
- The shot map in the panel fills in as the replay reaches each landing.
  Above it (beside it with the phone upright), the spin estimate for the
  latest landing. See [Spin estimate](#spin-estimate).
- Keys: Space or K to play and pause, ← and → to step one frame, Esc to go
  back to scoring.
- Automatic scoring pauses while a replay is open and starts again when you
  tap **Back to scoring**.

The app keeps the last 12 seconds of camera video as 640-pixel-wide JPEG
frames, with where the tracker saw the ball in each frame. A replay runs from
just before the serve to just after the point was given, up to 10 seconds. A
point you add by hand gets the 5 seconds before it.

Replay limits:

- Slow motion can't add frames the camera didn't record. At 30 fps, ¼ speed
  shows each frame for about an eighth of a second, so it looks jerky. Use
  60 fps.
- Replays are 640 pixels wide, so they are softer than the live picture.
- In rallies longer than about 10 seconds, the start of the rally is cut off,
  and the panel says so.
- Only the latest point's replay is kept.
- The path only shows where the tracker found the ball. A gap in the line
  means it lost the ball for those frames (blur, or someone in the way).
- It uses about 20–40 MB of memory with a real camera, and never more than
  60 MB.
- On iPhone, iOS 16.4 or later encodes frames in the background. Older
  versions use a slower method that records at most 30 frames a second.

## Shot map and rally length

The app maps each bounce onto a top-down view of the table. Your side of the
table (the camera's side) is at the bottom of the map, and its left end is
the end on the left of the camera picture.

- **In the replay**, a map of the rally sits beside the video and fills in as
  it plays. The landings appear in the order they were played, numbered by
  shot and joined by lines, with the serve's path dashed. The serve's first
  bounce, on the server's side, is an open ring. If the point was lost on a
  bad bounce (two bounces on one side, or a serve that lands on the wrong
  side), that bounce is red with a cross. A tag such as "7-shot rally" gives
  the length.
- **During a rally**, the bar at the bottom counts the shots that have
  landed, for example "Rally: 3 shots". After the point it gives the rally's
  length.
- **At the end of each game**, the slate shows every landing of that game. Each
  dot is in the colour of the player who hit it (red for A, black for B), so
  your dots are on your opponent's half. Rings are where serves landed. The
  bars at the ends of the table show each player's end, and the map is turned
  so the ends match the two halves of the slate. Under it are the longest
  rally and the average length. The match slate does the same for the whole
  match.

A rally's length counts every shot that landed on the other side, the serve
included, plus the last shot if the player hit the ball but it didn't land
(into the net, long or wide). A serve that doesn't land counts as 1.

### For accurate landing spots, tap the 4 corners

Tapping the table top finds its edges automatically. That is good enough for
scoring, but the corners it finds can be a few centimetres off, which moves
every landing on the map. For the shot map, set the corners yourself:

1. In setup, under **Table**, tap **Tap the 4 corners**. The setup panel moves
   out of the way.
2. Touch near a corner of the table top. A magnifier shows the picture under
   your finger. Slide until the cross sits on the corner, then let go. Do the
   other three corners in any order. A corner the camera can't see goes in
   the dark border round the picture, where you think it is.
3. **Undo** takes back the last corner, and **Cancel** keeps the table you had.
   After the fourth corner, the app says "Table set from your 4 corners".
   **Adjust** lets you drag a corner to fix it, and **Undo** next to it takes
   back changes to the table, one at a time, even after you close setup.

Use the outer corners of the white edge lines, and keep the phone still on its
stand while you tap.

### How accurate it is

These numbers come from the simulated table, run through the real tracker.
The simulation has no camera noise, glare or heavy motion blur, so a real
camera will do worse. Each cell gives the typical distance between a mapped
landing and where the ball really bounced, then the distance 9 in 10 landings
were within.

| How the table was set | Along the table | Across the table |
| --- | --- | --- |
| 4 corners tapped (each up to 2 pixels off) | about 1–2 cm, 9 in 10 within 3 cm | about 2 cm, 9 in 10 within 3–5 cm |
| Table top tapped, blue or green table | about 2 cm, 9 in 10 within 4 cm | about 7 cm, 9 in 10 within 10 cm |
| Table top tapped, grey table | about 2 cm, 9 in 10 within 4 cm | about 3 cm, 9 in 10 within 6 cm |

On the blue and green tables with the table top tapped, landings were
shifted about 7 cm away from the camera. Rally length matched the simulation
in 106 of 112 rallies.

Shot map limits:

- Only bounces are mapped, not the ball's flight. A shot that goes into the
  net, long or wide has no landing to show.
- Positions across the table are less accurate than along it. From beside the
  table, the camera sees the table's width squashed, so each pixel of error
  covers more of the table.
- At 30 fps the bounce is found less precisely, so landings move by a few
  more centimetres.
- Rally length needs the camera to see the last bat hit. If the bat hides the
  ball, a rally that ended in the net or long is counted one shot short.
- Edge balls are drawn on the edge of the table.
- A bounce the camera missed but the app assumed (see
  [When the camera misses a bounce](#when-the-camera-misses-a-bounce)) counts
  in the rally length but has no spot on the map.
- The longest and average rally only count rallies the camera followed. A
  point you add by hand keeps what the camera saw of that rally.
- Rallies aren't saved. The maps and stats start again if you reload the app
  or resume a match.

## Spin estimate

The app estimates the spin on every shot that lands on the table. Wherever it
shows one, it says it is an estimate.

It is shown in the replay, next to the shot map, for the latest landing the
replay has reached: the kind of spin, about how much, and which shot it was
(numbered like the landings). The ball beside it turns the way the estimate
says, as the camera sees it. With Reduce Motion on, it stays still and the
arrow shows the direction.

The kinds are heavy topspin, topspin, light topspin, little spin, light
backspin, backspin and heavy backspin. Amounts are in rpm (turns per minute),
rounded to the nearest 100 below 1,500 rpm and the nearest 250 above. If the
camera saw too little of the shot, or the possible spins cover too wide a
range, the panel says "Too unsure to call" instead of guessing.

### How it works

A phone camera can't see the ball turn. A loop spins 3,000–9,000 times a
minute, several turns between two frames. So the app works the spin out from
what it does to the ball, the way a coach reads it:

- in the air, topspin pulls the ball down faster than gravity, and backspin
  holds it up;
- on the bounce, topspin makes the ball kick on faster, and backspin makes it
  check up and slow down.

From the table's 4 corners, the app works out where the camera is and how
wide its lens is. For each landing it fits a model of a spinning ball (gravity,
air drag, lift from spin, and the bounce) to the ball's path in the picture
before and after the bounce, in 3D. The flight and the bounce each give a
range of likely spins, and together they give the estimate and how sure it is.
This runs once per rally, after the point, and takes about 15–20 ms on a
laptop. A phone is slower.

### Frame rate: it needs about 60 fps

At 30 fps the camera sees each shot half as often, sometimes only a handful
of times between the bounce and the next hit, and real 30 fps video blurs more
than the simulation shows. So:

- The setup panel shows how many frames a second the camera is giving the
  app. Below 50, it says spin estimates need about 60, and that scoring at 30
  needs bright light. When you start scoring, a message says it again.
- Below 50 fps, the app shows only the kind of spin, marked "rough at 30
  fps" (or whatever the rate was), with no rpm.
- Some phones and browsers give the camera at 30 fps even though the app asks
  for 60. If the setup panel shows about 30, spin will stay rough on that
  phone. Good light helps either way: it cuts motion blur.

### How accurate it is

These numbers come from the simulated table, which gives every shot spin,
with air drag, lift from spin and friction on the bounce. The estimate never
sees the true spin. "Right kind" counts shots
with clear spin (over 600 rpm) where the label said topspin or backspin
correctly; "wrong way" is topspin called backspin or the other way round. The
errors are between the estimate and the true spin.

| Camera | Right kind | Wrong way | Typical error | 9 in 10 within |
| --- | --- | --- | --- | --- |
| 60 fps, 4 corners tapped (3 table colours) | 171 of 174 | 1 | about 100–250 rpm | about 800–1,150 rpm |
| 60 fps, table top tapped | 107 of 111 | 1 | about 250 rpm | about 1,300 rpm |
| 60 fps, corners tapped, wobble and uneven frame times added | 84 of 88 | 0 | about 200 rpm | about 1,000 rpm |
| 30 fps, 4 corners tapped | 88 of 98 | 0 | about 200 rpm | about 1,450 rpm |
| 30 fps, corners tapped, wobble and uneven frame times added | 86 of 99 | 0 | about 500 rpm | about 1,450 rpm |

"Wobble" moves each tracked ball position by about 0.7 pixels, and frame
times are off by 2–3 ms, as a stand-in for a real phone's blur and timing (not
measured on a phone). At 30 fps with both, loops read about 20% low. The first
row was measured again after the latest tracker changes; the others are from
before them.

Things to know:

- **It's a best case.** The simulated ball follows nearly the same physics
  the estimate assumes, and the simulated camera is sharp and steady. A real
  ball, table and camera will do worse. The kind of spin is the dependable
  part; treat the rpm as a rough guide.
- **Sidespin isn't measured.** From beside the table, sidespin moves the ball
  toward or away from the camera, which one camera can't see well. A serve
  with heavy sidespin can read as little spin or with the wrong amount.
- **Light spin is hard to tell from little spin.** Below about 1,000 rpm, the
  label can say "little spin".
- **Pushes often read low**, up to a third under their real spin. Loops were
  typically within 10–20%.
- **It needs to see the ball.** It needs about 0.07 s of flight before the
  bounce or 0.06 s after. If the bat, a player or the net hides the ball, it
  says "Too unsure to call".
- **Uneven frame timing adds error.** Phones don't always deliver frames
  evenly, and each late frame looks like a change of speed.
- **Tap the 4 corners.** The estimate leans on the camera model, which comes
  from the corners. With the table top tapped, the corners found can be a few
  centimetres off, and the estimate is less accurate (second row above).

## Setting up the phone

Put the phone **beside the table, in line with the net**, 1.5–3 m back and at
least 40 cm higher than the table top, held **sideways**. The whole table and
some space above it should be in view. From that position the net is a
straight line in the picture, so the app can tell which side the ball is on
even when it is in the air. You can set up with the phone in your hand and
stand it there afterwards (see [Scan, then stand the phone](#scan-then-stand-the-phone)).

These make the biggest difference to scoring, most first:

- **Light.** In a dim room the camera keeps its shutter open longer, so a fast
  ball smears into a faint streak and bounces get missed. Turn on every light
  you have.
- **60 fps.** The setup panel shows the rate the camera is giving. Phones
  often drop to 30 in dim light.
- **A steady stand, or a steady hand.** Rest the phone on something solid
  if you can. No room for a stand? Hold it: the app follows the table in
  every picture (see [Holding the phone](#holding-the-phone)).
- **Shirts that aren't the ball's colour.** The app can follow a white shirt
  instead of a white ball. The ITTF's competition rules ask for this too.
- **A clear view.** Nobody standing between the phone and the table.

### Scan, then stand the phone

You don't have to set up with the phone already on its stand. Set up with it
in your hand, then put it down and leave it:

1. Hold the phone sideways near the net, facing the table. Tap the table top,
   then tap the ball or pick its colour. The picture holds still while you
   touch it (see [Holding the phone](#holding-the-phone)).
2. Press **Start scoring**.
3. Stand the phone beside the table, level with the net, 1.5–3 m back and at
   least 40 cm higher than the table top: on a tripod, a shelf, or a box on a
   chair. Turn it to face the table, with all of the table in view, and let go.

While you carry it, the app follows the table for as long as it can. When it
loses it, it stops scoring and says **Lost the table**. Once the phone has
been still for about a second, the app looks for the table by itself, with no
tap: it says **Found the table again** and scoring carries on. If it followed
the table all the way, it simply takes up the new view. If it can't find the
table from where the phone stands, it tries again a few seconds later, then
less often. After two misses it says so: stand the phone higher, with all of
the table in view, or tap the table in setup. Moving the phone starts it
looking again.

To find the table without a tap, the app looks for the biggest patches of the
colour you scanned, split up by the white lines, and starts the same fit a tap
starts from the middle of each. It keeps whichever fits the table's lines
best. It does this on a picture twice as wide as usual, because from a phone
stood back and low the lines are thin: the table's long edges can be a single
pixel thick, and the app finds lines that thin. Seen that flat, a real table
top also mirrors the room a little, like a dull mirror. It looks lighter and
greyer than it did from where you scanned it, its far side most, so a paler,
greyer shade of the scanned colour counts as the table too. Finding it takes
about half a second on a laptop, so expect one to two seconds on a phone. It
runs alongside the camera, so the picture keeps going meanwhile.

If the phone never seems to lie still (someone keeps walking past it), the app
looks anyway, every few seconds, once the table has been lost for a while. It
works the same with the phone stood upright, though sideways shows more of the
table.

**If it still can't find the table:**

- **Check the version** at the foot of the start screen. The app loads a new
  version by itself when it's opened, but one left open in the background can
  keep running an old one until it's closed and opened again.
- **Tap the table yourself.** Open setup and tap the table top, with the phone
  where it stands. The picture holds still while you touch it.
- **Share this view.** While the table is lost, setup has a **Share this view**
  button. It makes a picture of what the camera sees, with what the app made of
  it written underneath, to send to whoever is helping you.

Finding the table again was tried in the simulation on 303 pairs of views.
Each time the table was first found by a tap from where someone holding the
phone might stand: 0.3–1.2 m back from the table, 0.5–0.9 m above it, up to
0.8 m either side of the net. Then the phone was stood 1.4–3 m back (0.5–1.4 m
with the 0.5× lens), up to 0.4 m either side of the net, at one of these
heights. Each pair had one of the three table colours and one of three floors,
a room round the table, players in half of them, and a top somewhere between
fairly matt and fairly glossy, mirroring the room when seen flat:

| Stood above the table top | Found | Outline within 3 pixels | In the wrong place |
| --- | --- | --- | --- |
| 0.9–1.3 m | 98 of 101 | 98 | 0 |
| 0.35–0.9 m | 101 of 101 | 98 | 3 |
| 0.2–0.35 m | 92 of 101 | 91 | 1 |

"Within 3 pixels" means the outline was less than 3 pixels off on average and
the net less than 5, in the 480-pixel-wide picture, the same test as for a
tap. A miss isn't the end: the app keeps trying while the phone lies still.
Before the app allowed for the paler top and the thinner lines, it found the
table well in 79 of 98 views stood 0.35–0.9 m up with a fairly glossy top, and
in 22 of 60 stood 0.12–0.35 m up even with a matt one.

In full simulated matches, the table was found by a tap with the phone in
the hand, 0.5–1.8 m from the table. Ten seconds in, the phone was carried for
3 seconds and stood 0.8–2.4 m back and 0.45–0.9 m above the table top. There
were six spots, each on all three table colours, with players, a room round
the table, a fairly glossy top and a grainy picture: 18 matches of 200 seconds
at 60 fps. In 15 of them the app lost the table on the way and found it again
about a second after the phone came to rest (plus the finder's own time, which
the simulation doesn't count), the outline nowhere more than 1.3 pixels off.
In 2 it followed the table all the way and took up the new view. In the other
one the scan itself had gone wrong (on a grey table, the tap put the outline
well off the table), so the colour it looked for afterwards was the wrong one,
and it never found the table. In the app you'd see the wrong outline before
putting the phone down. Of the 334 points played after the phone was put down
in the other 17, 313 went to the right player. With the phone stood at the same
spots from the start and the table tapped there, on a matt top, 355 of 375 did:
putting the phone down after scanning costs next to nothing.

### When the whole table doesn't fit

In a small room the phone may not go far enough back to see the table's
ends. Usually the near corners drop out of the bottom of the picture. You
don't need to see them:

- **Use a wider lens, if the phone has one.** Setup then shows a **Lens** row
  under **Table**. An iPhone's 0.5× lens fits the whole table in from about
  half as far back. The table sits somewhere else in the new picture, so
  changing the lens clears it: tap the table again. **Undo** brings back the
  lens and the table you had.
- **Tap the table top as usual.** The app looks for the table's white
  edges, its centre line and the net, and fits a whole table to the ones it
  can see. So it places the ends even when they're off the picture, and
  says so. Check that the dashed net line sits on the real net.
- **If the lines are too faint to go on**, the app falls back to the
  table's colour and opens **Adjust**. The picture shrinks, with a dark
  border round it for what the camera can't see. If the net line isn't on
  the real net, slide the **net handle** (the tab on that line) along until
  it is. That moves only the corners that are off the picture.
- **Or place the corners yourself.** In **Tap the 4 corners** and in
  **Adjust**, a corner can go in the border past the picture's edge. While you
  drag a corner, the two table edges that meet there are drawn on across the
  screen, so you can line them up with what you can see of those edges.

Every change to the table can be undone with **Undo**, one at a time (the
last 30), even after closing setup or restarting the app. A change that would fold the
table's outline over is put back straight away.

The near edge of the table has to be in the picture. Without it the app
can't work out where the table is, and it says so. Tilt the phone down until
the near edge shows.

Finding the table was tried on 120 views drawn by the simulation, from
where someone holding the phone might stand: 0.3–1.6 m back from the table,
0.55–0.95 m above it, up to half a metre either side of the net, either
lens, on the three table colours and three floors, players in half of them.
It found the table in 117. In 110 of them the table's outline was less than
3 pixels off on average and the net less than 5. The other 7 were further off;
in the last 3 it said it couldn't find the table. The finder it replaced
placed 26 of the 120 that well. It takes about a quarter of a second on a
laptop, so expect up to a second on a phone.

In the simulation, closer cameras scored about as well. Each cell is 3
matches of 150 seconds, one on each table colour:

| Camera back from the table | Clear view, 60 fps | Players, glare and grain, 30 fps | Furthest-off corner found |
| --- | --- | --- | --- |
| 2.3 m (whole table in view) | 44 of 45 | 40 of 48 | about 3 pixels |
| 1.6 m | 44 of 45 | 41 of 46 | about 5 pixels |
| 1.2 m (near corners off the picture) | 43 of 45 | 48 of 50 | about 7 pixels |

The pixels are in the 480-pixel-wide picture the app works on. The shot map
and spin estimate weren't checked at these distances; both lean on the
corners, so expect them to be rougher.

### Holding the phone

No room for a stand? You can hold the phone through the whole match,
standing beside the table:

- **Set up as usual.** Hold the phone sideways, in line with the net, and
  tap the table top. The moment you touch the picture it holds still, with
  a **Picture paused** tag, so you can tap and drag while the phone wobbles.
  It stays paused through **Tap the 4 corners** and **Adjust** until you
  finish or press **Done**; a single drag from the setup panel lets go with
  your finger.
- **The outline follows the table in every picture.** The app matches the
  table's edges and lines against the picture the corners were set on, every
  frame, and moves the outline with the table.
- **The ball tracker sees a still table.** Each picture is drawn back the
  way the phone saw it at setup before the tracker looks at it, so the
  table, its lines and the net stay put while your hand moves. Rallies carry
  on through the wobble.
- **If the table can't be found** (the phone points away, or something
  covers the lens), the app stops scoring, the outline turns dashed, and it
  says **Lost the table**. Point the phone back at the table and scoring
  carries on. Or stand the phone facing the table and leave it: once it is
  still, the app finds the table again by itself (see
  [Scan, then stand the phone](#scan-then-stand-the-phone)). Or tap the table
  in setup.
- **It remembers.** The picture the corners were set on is kept with the
  table, so after restarting the app it finds the table again even if the
  phone is held a little differently.

For the steadiest picture, hold the phone in both hands with your elbows
against your sides, and stay where you set up. Turning and tipping the phone
does no harm. Moving it sideways does a little: the net stands above the
table, so it shifts against the table top, and it can pull the outline
up to about a pixel for every 2 centimetres the phone moves. If you move to a new spot,
tap the table again. Close to the table, the 0.5× lens keeps more of it in
view as your hand moves.

In the simulation, a phone held in the hand scored about as well as one on
a stand. The steady hand turns by a degree or two and drifts a centimetre
or two, with a quick re-aim every 10 to 20 seconds; the shakier one does
twice that. Each cell is 3 matches of 200 seconds at 60 fps, one on each
table colour, with players, a room round the table and a grainy picture,
the table found by tapping it:

| Phone | 1× lens, 1.8 m back | 0.5× lens, 0.8 m back |
| --- | --- | --- |
| On a stand | 62 of 64 | 58 of 60 |
| In a steady hand | 65 of 65 | 60 of 62 |
| In a shakier hand | 62 of 63 | 58 of 63 |

Points given to the right player. The outline kept to the table within
about half a pixel half the time (three quarters, in the shakier hand), and
within about a pixel nine times in ten, in the 480-pixel-wide picture.

When the phone is knocked or moved a long way at once, the app searches for
the table across the picture. In the simulation, the phone was turned,
tipped and moved by up to 9° and 15 cm between setting the corners and
matching. The pixels are in the 480-pixel-wide picture:

| Conditions | Found again | Typical error | Worst error |
| --- | --- | --- | --- |
| Clear view | 45 of 48 | 0.3 pixels | 1.0 pixels |
| Players, glare and grain | 38 of 48 | 0.4 pixels | 1.8 pixels |

None was put in the wrong place. The misses were the biggest moves, and,
with players standing in front of the table's ends, a few moves the app
couldn't confirm. In the app a miss leaves the outline where it was and the
app keeps looking.

## How well it scores

These numbers come from the simulated table, run frame by frame through the
real tracker and referee. Each row is several 200-second matches on the blue,
green and grey tables. The simulation stands in for a real camera, and
nobody has measured the app on a real table yet. Read the rows as what helps
and what hurts, not as a promise.

| Conditions | Points given to the right player |
| --- | --- |
| Clear view, 60 fps | 187 of 188 |
| Clear view, 30 fps | 61 of 61 |
| Players in the picture, 60 fps | 176 of 177 |
| Players, and the blur of a 1/60 s shutter | 175 of 185 (95%) |
| Dim room, 60 fps | 200 of 243 (82%) |
| Dim room, 30 fps | 124 of 187 (66%) |
| Phone held in the hand, players, 60 fps | 245 of 253 (97%) |

"Dim room" piles on everything at once: a 1/60 s shutter (1/30 s at 30 fps),
players, glare from ceiling lights, a grainy picture, flickering light,
exposure changes, a stand that shakes a little, and the white or orange ball
setting in place of the exact ball colour.

The demo in the app sends the simulated table through the browser's video,
the way a camera's picture comes in. Two runs of it in a browser matched 58
of 60 calls, in good light: one using the demo's exact table corners, one
set up by hand by tapping the table, the white ball and the 4 corners.

### When the camera misses a bounce

Most wrong calls start with a bounce the camera didn't see. Two rules make up
for some of them. They are guesses, so they are kept narrow:

- If the ball crosses the net and the other player hits it back, but no
  bounce was seen on their side, the app takes it that the ball landed and
  plays on. It does this at most once in a row, and ignores hits it sees
  within about 25 cm of the net, where a real hit is rare and a false one is
  common. These bounces have no spot on the shot map and no spin estimate.
- If the camera only picks up a serve at its second bounce, on the
  receiver's side, the app still starts the rally.

What still goes wrong in the simulation:

- A bounce missed with nothing seen around it to make up for it. The app
  then gives the point to the wrong player, usually as "No return" or "Ball
  bounced twice".
- A serve whose second bounce was missed is called a serve fault.
- In a dim room the blurred ball is lost more often, so both happen more.

## Running it on your phone for free

The camera only works over **https**, so the app needs a free https host.

**Vercel** (you already use it):

1. Put this folder in a GitHub repo and push it.
2. On vercel.com: **Add New → Project →** pick the repo → **Deploy**. Leave
   the framework as "Other". There is nothing to build.
3. Open the `*.vercel.app` link on your phone in Safari. Tap **Share → Add to
   Home Screen**.

**GitHub Pages** also works: repo **Settings → Pages →** deploy from the
`main` branch, root folder.

To try it on your computer, open a terminal in this folder, run the command
below, then open http://localhost:8161. Browsers allow the camera on
localhost. If the page is a list of files instead of the app, the server was
started in another folder: stop it with Ctrl+C and start it again from here.

```bash
python3 -m http.server 8161 --bind 127.0.0.1
```

`--bind 127.0.0.1` keeps the server on this computer, so other devices on your
Wi-Fi can't browse the folder.

## Testing

```bash
npm test
```

This runs the unit tests in Node: scoring rules, the referee (with the
missed-bounce rules), the table's corners from its outline (and its hidden
ends from the edges that can be seen), finding the table from a tap on
tables drawn from where someone holding the phone might stand, the table
lock (finding a drawn table again after the view turns, shifts or tips),
finding the table again with no tap after the phone is stood somewhere else
(stood low too, where its top looks paler and its edges are lines a pixel
thick),
telling a phone lying still from one being carried, following the table
from picture to picture and steadying the picture, the
tracker's rules for net crossings, bat hits and specks along the table's
lines, the replay buffer and clip timing, rally records and rally length,
bat hit detection, and the spin estimate (the camera model, ball flight and
bounce, and fits of made-up shots with known spin).

To check the whole camera pipeline on the simulated table, open the app in a
browser and run this in the developer console:

```js
const { runSim } = await import('./tests/simulate.js');
await runSim({ seconds: 120, fps: 60, theme: 0 }); // themes 0–2, fps 30 or 60
```

It renders simulated frames, runs them through the real tracker and referee,
and reports how many points the app gave to the same player as the
simulation. These options make the picture harder:

- `look: { players: true, glare: true, exposure: 1 / 60 }` draws people at
  the ends, glare from ceiling lights, and the blur of that shutter speed.
- `camera: { noise: 5, flicker: 0.02, ae: 0.08, shake: 0.2, bumps: 2 }` adds
  grain, flickering light, exposure changes, shake (in pixels) and knocks to
  the stand (per minute).
- `ball: 'preset'` tracks the app's white or orange setting instead of the
  exact ball colour.
- `drop` (for example `0.15`) leaves out that share of frames, and `jitter`
  (seconds, for example `0.003`) makes frame times uneven, like a phone that
  can't keep up.
- `detail: true` keeps every bounce, hit and call. `wrongCalls(result)` in
  `tests/sim-report.js` lists what happened before each wrong call.

The "Dim room, 60 fps" row in [How well it scores](#how-well-it-scores) is:

```js
await runSim({
  seconds: 200, fps: 60, theme: 0, ball: 'preset',
  look: { exposure: 1 / 60, players: true, glare: true },
  camera: { noise: 5, flicker: 0.02, ae: 0.08, shake: 0.2 },
});
```

At 30 fps it used `exposure: 1 / 30` and `noise: 7`.

One match takes a few minutes. `tests/sim-batch.js` runs many at once in the
browser (see the top of the file). `tests/run-node.mjs` runs them in Node
instead, from a JSON list of jobs. It writes each result to a file as it
comes in, so a long run that stops can carry on where it left off. It needs
a canvas library, which this installs without adding it to the project:

```bash
npm install --no-save @napi-rs/canvas
```

```bash
node tests/run-node.mjs jobs.json results.jsonl
```

Each job is the options for `runSim` plus a `name`. `seed` plays the same
match again, to compare two settings. `kind: 'placement'` or `'spin'` runs
the shot map or spin check below instead.

`tests/inspect-sim.js` makes sheets of the frames around each false or
missed bounce, or where the tracker followed something that isn't the ball.

To try a table that doesn't fit, add `?demoCam=` to the app's address before
starting the demo. `?demoCam=1.2` puts the demo's camera 1.2 m back from the
table, too close to see the near corners (the usual is 2.3). `?demoCam=1.2,0.6`
also sets its height above the table top (the usual is 0.95 m), and a third
number moves it that far along the table from the net, in metres. In
`runSim`, the same is `look: { camera: { back: 1.2 } }`.

To try a phone held in the hand, add `demoHand=1` (or 2 for a shakier hand).
`demoLens=0.5` gives the demo camera the 0.5× lens, and `demoRoom=1` draws a
room round the table (walls, a door, a floor), which makes finding the table
harder. For example `?demoCam=0.8,0.65,0.05&demoLens=0.5&demoHand=1&demoRoom=1`
stands close beside the table with the 0.5× lens, holding the phone. In
`runSim`, the same is `look: { camera: { back: 0.8, height: 0.65, side: 0.05,
f: 490 }, hand: 1, room: true }` with `finder: true`, which finds the table
the way a tap does. `room: { sheen: 0.6 }` makes the table top mirror the
room when seen flat, as a real one does (0 is none, 1 a glossy top), so from
a phone stood low it looks paler.

To try scanning the table with the phone in your hand and then standing it
beside the table, add `demoPlace=` with where it is put down:
`demoPlace=2,0.6,-0.1,12` picks the phone up 12 seconds into the demo and,
2.5 seconds later, stands it 2 m back, 0.6 m above the table top and 0.1 m
along from the net. For example
`?demoCam=0.9,0.75,0.5&demoHand=1&demoRoom=1&demoPlace=2,0.6,-0.1,14`. In
`runSim`, the same is `look: { place: { at: 14, carry: 2.5, camera: { back:
2, height: 0.6, side: -0.1 } } }` with `finder: true`. The result's `place`
says when the table was lost and found again, and how the points after that
went.

To check the replay screen without a table, start the demo, then run this in
the console. It records one simulated point faster than real time and opens
its replay:

```js
const { recordPoint } = await import('./tests/replay-sim.js');
const r = await recordPoint({ fps: 60, theme: 0 });
window.__ppc.showReplay(r.clip, r.meta);
```

To check how accurate the shot map is, run this in the console. It plays the
simulated table faster than real time and compares the app's landing spots
and rally lengths with what really happened:

```js
const { runPlacement } = await import('./tests/placement-sim.js');
await runPlacement({ seconds: 180, fps: 60, theme: 0, corners: 'tapped' });
```

`corners` can be `'detect'` (the table top tapped), `'tapped'` (the 4 corners
tapped, each up to `tapErr` pixels off, 2 by default) or `'truth'` (exact
corners).

To check the spin estimate, run this in the console. It compares each
estimate with the spin the simulation really gave the ball:

```js
const { runSpin } = await import('./tests/spin-sim.js');
await runSpin({ seconds: 180, fps: 60, theme: 0, corners: 'tapped' });
```

`noise` (pixels) and `jitter` (seconds, for example `0.002`) add wobble to the
tracked ball and its frame times, to stand in for a real camera.

## Limits

Some calls are hard to make from one phone camera, so fix these by hand:

- **Lets**: a serve that touches the net and then lands correctly. Press
  **Let**.
- **Volleys**: hitting the ball before it bounces on your side is scored as
  if the ball went out.
- **Edge balls and side hits** right at the table edge can go either way.

With the phone close to the table:

- **A bounce off the picture can't be seen.** The ends of the table may be
  out of view, so a ball that lands there can be missed.
- **Estimated ends are rough.** The further a corner is off the picture, the
  more a small error at the edges you can see moves it. Check the net line,
  and set the corners by hand if it won't sit right.
- **Keep the phone in line with the net.** From well off to one side, working
  out the hidden ends can fail or come out wrong.

When the phone moves:

- **The table needs edges and lines to match on.** A table that looks much
  like the floor, in a dim room, may give too little; then the app takes the
  camera to stay put, as if there were no lock.
- **A very big move** (more than a fifth of the picture) may not be found.
  Point the phone back at the table, or tap the table in setup.
- **Moving sideways shifts the outline a little.** The net stands above the
  table, so it moves against the table top, and the outline follows it a
  little: up to about a pixel for every 2 centimetres. If you move to a new
  spot, tap the table again.
- **Stood too low, it may not find the table again.** From less than about
  35 cm above the table top, the lines are thin and squashed together. In the
  simulation it found the table in about 9 views in 10 from 20–35 cm up. Stand
  the phone higher, or tap the table in setup.
- **Finding it again without a tap goes by the table's colour.** It looks for
  the colour you scanned, or a paler, greyer shade of it, so a big floor or
  wall of that colour can lead it astray. It checks the white lines too, so
  then it mostly finds nothing rather than the wrong thing. Changing the light
  a lot after the scan can make the colour look too different to find. Check
  the outline after scanning: if it's off the table, the colour it remembers
  is wrong too.
- **Stand the phone on the side of the table you scanned from.** The players
  are set as the camera's left and right. From the other side of the table
  they swap, and points go to the wrong player.
- **It's only been tried in the simulation.** A real phone's picture also
  bends a little toward its edges and is read out line by line while it
  moves, which the simulation doesn't draw. Expect a real hand to do somewhat
  worse than the numbers above.

From very close and low, with the 0.5× lens:

- **A long ball that bounces on the floor just past the end** can look like
  a bounce on the end of the table, so the app can give that point to the
  wrong player. Fix it by hand.

Most wrong calls come from bounces the camera missed. These make that more
likely:

- **A dim room**, worst at 30 fps. See [How well it scores](#how-well-it-scores).
- **A shirt the colour of the ball.** The app can follow the shirt instead of
  the ball. It keeps a second track on anything moving fast and switches to
  it when it looks like the ball, but not always in time.
- **A shaky stand.**
- **Someone between the phone and the table.**
- **Very fast smashes at 30 fps.** These can blur into a streak that is too
  faint to track.
- **Sending the ball back too soon.** Wait for the score to change before
  sending the ball back across the table. Within about 2 seconds of the last
  bounce, the app can take it for a return.

## Files

| File | What it does |
| --- | --- |
| `js/match.js` | Score, serve order, games, ends, doubles rotation |
| `js/referee.js` | Turns bounces into points and writes down each rally |
| `js/vision.js` | Table detection, ball colour, ball tracking, bounce and bat hit detection |
| `js/rally.js` | Rally length, rally stats, and what each bounce in a replay was |
| `js/shotmap.js` | Draws the top-down table and the shot maps |
| `js/spin.js` | Spin estimate: the camera from the table corners, ball flight and bounce, fitting each shot |
| `js/geometry.js` | Maps between camera pixels and the table surface; works out the camera, and the corners it can't see, from the table's edges |
| `js/tablefind.js` | Finds the table from a tap: fits a whole table (edges, centre line, net) to the white lines in the picture, so ends off the picture are placed too. Also finds it again with no tap, from the table's colour |
| `js/find-worker.js` | Runs the table finder off the main thread, so the camera keeps going while it works |
| `js/lock.js` | The table lock: finds the table again in each new picture, so the outline follows a phone that moves |
| `js/steady.js` | Follows the table in every picture and draws each picture back the way the phone saw it at setup, for a phone held in the hand. Also tells when the phone has been put down and lies still |
| `js/demo.js` | The simulated table for demo mode |
| `js/replay.js` | Keeps recent frames and ball positions, cuts each point's clip |
| `js/replay-worker.js` | Turns frames into JPEGs off the main thread |
| `js/replay-player.js` | The replay screen: playback, slow motion, scrubber, ball path |
| `js/board.js` | The flip scoreboard: cards, rings and how the cards turn over |
| `js/app.js` | Screens, camera, calibration, scoreboard, voice |
| `sw.js`, `manifest.webmanifest` | Offline use and home screen install |
| `tests/*.test.mjs` | Unit tests, run by `npm test` |
| `tests/scene.js` | Draws a table, net and floor from any camera, for the unit tests |
| `tests/simulate.js` | Plays a simulated match through the real tracker and referee |
| `tests/sim-batch.js`, `tests/sim-worker.js` | Many simulated matches at once in the browser |
| `tests/run-node.mjs` | Many simulated matches at once in Node |
| `tests/sim-report.js` | What happened around each wrong call |
| `tests/inspect-sim.js` | Frames around tracker mistakes, to look at |
| `tests/placement-sim.js`, `tests/spin-sim.js`, `tests/replay-sim.js` | Shot map, spin and replay checks |
