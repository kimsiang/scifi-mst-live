# SciFi-MST Live

Explore a simulated scintillating-fibre muon scattering tomograph, then plan a deployment with its target and tracking geometry. Both workspaces run in the browser.

[Open the event display](https://kimsiang.github.io/scifi-mst-live/) · [Open the deployment planner](https://kimsiang.github.io/scifi-mst-live/planner/)

## Plan a survey

1. Open **Deployment planner** from the event display to carry over the active slab dimensions, reinforcement and detector geometry. Opening the planner directly starts with a reinforced-concrete slab example. If a device already has a draft, the planner offers the incoming layout separately.
2. In **Layout**, select a detector to edit its footprint, elevation and yaw. Drag a selected item to move it, or enter surveyed coordinates in millimetres. Use **Add object** for another detector, an inspection volume, a keep-clear box or a dimension. Use **New plan** to start an empty survey.
3. Use **Import CAD** for registered multipart OBJ or ASCII/binary STL files. Select the source units before importing. The importer retains shared coordinates and separate model components. Use a tessellated mesh export from CAD. The planner accepts up to 12,000 triangles per plan.
4. Open **Exposure**. The planner pairs every upper panel with each lower panel beneath it. Enter the deployment duration and local flux assumptions to see the expected coincidences for each pair and region of interest (ROI).
5. In **Field drawing**, set the section line and north direction. Choose the sheet size, plan scale, section scale and layers. Export **SVG** or **PNG**, or use **Print / PDF** with landscape paper at 100% to preserve the stated scales. Check the scale bar on the physical print.
6. **Save plan** downloads editable JSON with the geometry, fields and drawing preferences. **Open plan** restores it on another device. The working draft is also saved in the current browser when space is available. **Undo edit** restores the previous layout after an import or a new plan.

## What the recording demonstrated

The supplied *GScan Plan* recording shows a pre-deployment workflow. The table describes visible actions and their SciFi implementations. It does not establish the internals of GScan’s software.

| Recording time | Demonstrated task | SciFi implementation |
| --- | --- | --- |
| 00:04–00:17 | Open a plan and load the pieces of a structure | Portable plan files, grouped CAD import, shared world coordinates and editable material labels |
| 00:18–00:35 | Place detectors above and below the structure | Upper and lower panels with editable active dimensions, three-dimensional positioning, yaw and surface placement |
| 00:36–00:51 | Mark what to scan and where detectors cannot go | Box-shaped ROIs, keep-clear volumes and contact warnings |
| 00:55–01:07 | Record set-out distances and clearances | Named two-point measurements of full distance or an X, Y or Z component |
| 01:08–01:19 | Pair detectors and estimate counts over an exposure | Finite-panel acceptance, coverage guides, per-pair rates, counts through each ROI and the union of all ROIs |
| 01:20–02:00 | Set north and a section, produce a scaled field sheet | Plan view and intersected vertical section with independent scales, dimensions, style and layer controls, A3/A4, SVG, PNG and print-to-PDF |

## How the SciFi planner works

| Module | Responsibility |
| --- | --- |
| [Geometry and plan files](planner/model.js) | Validates the versioned plan, applies source-unit conversions and builds the scene from the live telescope or imported geometry. X and Y are horizontal, and Z increases upward. |
| [Scene](planner/scene.js) and [object editor](planner/editor.js) | Project the same metric objects into an orbitable canvas or edit them numerically. Picking resolves a surface point in world coordinates. |
| [Pair acceptance](planner/physics.js) and [exposure view](planner/exposure.js) | Integrate straight rays between active rectangles, intersect ray segments with ROIs and scale the results to the selected exposure. A module worker keeps geometry calculations off the UI thread when available. |
| [Field drawing](planner/drawing.js) | Projects the layout and intersects boxes and triangles with a selected vertical section. The SVG stores physical page dimensions and is the source for the raster and print exports. |
| [Workspace](planner/app.js) | Keeps the model, scene selection, detector pairing, drawing settings, undo and local persistence in sync. |

Each simulated tracker arm becomes **one horizontal effective plane** at the mean of its superlayer midplanes. In the default live telescope, the active area is 500 × 500 mm on each arm and the effective midplanes are 754 mm apart. The event display continues to resolve individual layers, scattering, readout and track fits. Planned layouts stay with the planner.

The forecast integrates a configurable vertical intensity with an approximate cos²θ angular distribution over both finite apertures. It includes geometrical projection, pair efficiency and a user-supplied site transmission factor. Material labels do not determine this factor. A pair contributes to the combined ROI count once when its ray segment intersects any ROI. A muon crossing several pairs can produce several coincidences. Very small ROIs can be missed at the integration resolution. A site count prediction requires measured flux or transmission and detector calibration. The separate Python research framework provides the transport and reconstruction studies.

[Sea-level muon intensity and angular distribution, Particle Data Group §30.3.1](https://pdg.lbl.gov/2022/reviews/rpp2022-rev-cosmic-rays.pdf)

## Run locally and verify

Serve the repository root with any static HTTP server. The planner uses native browser modules and has no external runtime dependencies. The event display uses its existing Three.js CDN assets.

```sh
python -m http.server 8000
```

Open `http://localhost:8000/planner/` for the planner or `http://localhost:8000/` for the event display. Run the model and physics regression tests with Node.js 20 or newer.

```sh
node --test tests/*.test.mjs
```

The tests cover registered CAD assemblies, finite-area numerical reference calculations, close- and far-field acceptance, rotated panels, overlapping ROIs, exclusion contact and portable-plan round-tripping.
