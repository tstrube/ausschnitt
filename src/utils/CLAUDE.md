# Panel splitting (`panelSplitter.ts`)

Runs on each new page's image right after download. The module's doc
comment describes the algorithm and each function documents its step;
these are the invariants a change must keep:

- **Gutter-first.** A page is cut along its gutters, and its panels are
  exactly the cells between them - nothing is fitted to the artwork (a
  cell only changes by the bubble and edge-line rules below). A gutter is
  a band of 2+ lines straight across the area being cut, every line clean
  in one gutter color. The page is cut into rows, each row into columns,
  and so on, while every part is panel-sized (8% of the page, a very tall
  page measured as if cut to 1.5 times its width); at the page level a
  too-small part at the top or bottom is the title or footer and is
  dropped, and the page margin is measured again without it (a footer
  wider than the panels doesn't set their sides). No special case for a single page: a fix stays
  inside this model or leaves the page whole.
- **The safe direction is no split.** Anything that isn't a confident
  split stays one whole panel - an unsplit page is a minor inconvenience,
  a false split a broken one. A row gutter cut in one column but blocked in
  its neighbor leaves the whole page unsplit (the panels couldn't be read
  in order), and so do cells covering less than half the page
  (`MIN_COVERAGE`: the rest was dropped as too small). Blocked means a gap: the strip is clearly lighter than the
  column's lines right around it, not just a frameless panel's own
  background.
- **Gutter colors are measured per page**: the margin color from the
  page's corners (`estimateMarginColor`); only where that doesn't divide
  the page, a second inner color (a frame around gutters of another
  color). Never a fixed color. Pixel by pixel a gutter may be a little
  off its color (compression, dithering), but each line averages to it
  (`onGutterColor`): a pale area in the artwork near the gutter color, a
  light door frame beside white gutters, is off it evenly and no gutter.
- **Text isn't a gutter**: a gap between two parts that are both nearly
  all gutter color (lines of text, a form on a white panel) isn't cut
  unless drawn frames line it (both measured against the gutter's own noise,
  `gutterNoise`); the reading-order check also runs on the
  cut without that merge. Nor is a part holding only speech bubbles a
  panel (`onlyBubbles`).
- **Frameless panels** whose background is the gutter color
  (`alignGutters`): a gap with no panel edge on either side (`hasEdge`: a
  frame or straight artwork edge, looked for past antialiasing; a pixel is
  content once it's further off the gutter color than the gutter's own
  pixels are, `gutterNoise` - so a faintly tinted background against an
  exact white gutter is an edge) is never
  cut, whatever its width - joined before the reading-order check, so
  such gaps never count as cuts there. A band with an edge on one side is
  a gutter of the page's usual width (the median of the gutters left after
  joining) beside that edge; the rest is the frameless panel's
  background. A band under half that usual width isn't cut either, edges
  or not (`THIN_GUTTER_SHARE`) - a 2px door frame and a 2px gutter look
  the same, and the safe direction wins.
- **Speech bubbles** (`findBubbles`: a closed light area holding many
  small enclosed letters - or one the image edge cuts off, meeting one
  edge along at most 75% of its side; the margin meets several) may cross a gutter: a band clean apart from a
  bubble still counts when at most half of it lies under bubbles
  (`bubbleShare`), drawn frame lines run along both sides (`isFramed`),
  and it leaves room for a full panel on both sides (15% of the page,
  `CROSSED_MIN_PART_FRACTION` - a light strip in the art a bubble
  overlaps, like a door frame, often leaves only a sliver). The cell holding most of the bubble grows to take it in
  whole - so does every cell holding at least 40% of it, so a bubble
  shared across a gutter shows whole in both panels - and the rest of the
  added strip is painted in the page's measured gutter color, the outline
  redrawn toward it (`withBubbles`, `PanelCrop.paint`); painted panels are
  saved as PNG.
- **No light lines in the dark reader**: every panel side along a gutter
  loses 1px (`insetFromGutters`), then the near-white lines the gutter
  runs on with beyond its clean core, when the panel's own edge follows
  within 6 lines (`trimGutterLines` - white running on further is a
  frameless panel's background and stays), plus up to 2 antialiased lines blended
  between gutter and frame (`trimBlendLines`, a line lighter than the next
  along 75% of its length). Where the inner gutters'
  color continues as a frame around the panel area, panels on that edge
  lose it (`trimOuterFrame`).
- **Reading order** (`sortReadingOrder`): rows top to bottom, columns in
  the comic's reading direction (`ltr`/`rtl`), each column top to bottom.
  Each panel's box on its page is stored (`panels.box_*`), so a direction
  change renumbers stored panels without their images (`fetch.ts`'s
  `applyReadingDirection`).
- **Panel files are never rewritten** under an existing name: they're
  served with a 30-day `immutable` cache (`app.ts`).
- **Tests**: `detectPanelBoxes` (raw pixels in, crops out) is exported for
  `panelSplitter.test.ts`; `splitIntoPanels` is the file-in/files-out
  entry point. Every heuristic change gets a synthetic test case and a
  by-eye check against real pages.
