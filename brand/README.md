# CollabCode artwork

[The standalone logo](../public/collabcode.svg) is the editable source for the mark. Its linked brackets represent two collaborators. Use [the transparent PNG](CollabCode-logo.png) where SVG is unavailable. For small icons and light backgrounds, use [the app tile](CollabCode.png). The native versions are [macOS](CollabCode.icns) and [Windows](CollabCode.ico).

The app packages include the finished artwork. To regenerate the artwork on macOS after changing the SVG, run `npm ci --prefix relay` to install the locked tooling, then `node brand/icons.mjs` from the repository root. The script uses sharp from the relay toolchain and Apple's iconutil. Generate the icons before packaging the app.

Windows creates a CollabCode shortcut inside the extracted folder on first launch if PowerShell and Windows Script Host are available. The command launcher still works without a shortcut. If you move the folder, delete the old shortcut and run Start CollabCode.cmd again.

## Design source

The [concept](CollabCode-concept.png) was created with the built-in imagegen tool. The final logo was drawn as vector paths and the icon tile was built separately. The concept prompt was

> Use case: logo-brand. Create a single exceptional original logomark for CollabCode, a collaborative software development app. True transparent background. Just the standalone symbol, no app tile, no backdrop, NO type or words. The symbol consists of exactly two bold, interlocking, angular open C-shaped links. Think two opposing chunky code brackets < and > each extended to hook around the other, left and right at equal heights, interweaving diagonally in the middle, a little like a geometric infinity sign. The silhouette should be close to square, about 1.24:1 width to height. Clean, beautiful, contemporary and highly legible at 24px. The left ribbon is luminous light lavender into vibrant iris purple, and the right ribbon is luminous mint into clear turquoise. Color-rich, light enough to pop on a deep midnight indigo surface. Carefully designed geometric construction, balanced negative spaces, precise 45-degree facets with subtly rounded corners, hefty uniform width bands, one simple folded crossover. Restrained small tonal shift at the overlap to show depth. Clean, stylised vector-quality graphic. Center the mark, large on a square transparent canvas with even narrow safe margins. No shadows outside the mark, no glow, no glass, no outlines, no bevels, no thin hairlines, no decorations, no extra icons, no letters besides the abstract shapes. No black or white background.
