# SciFi Muography

The Muon Technology Laboratory’s SciFi-MST Live workspace combines instrument simulation and deployment planning.

Plan a detector deployment, inspect individual simulated muons in that layout, estimate the exposure and export a field drawing. All four views use the same survey geometry and coordinates in millimetres.

[Open the workspace](https://kimsiang.github.io/scifi-mst-live/) · [Start in Layout](https://kimsiang.github.io/scifi-mst-live/planner/#layout) · [Standalone reference instrument](https://kimsiang.github.io/scifi-mst-live/instrument.html)

## Use the workspace

1. **Events** opens the SciFi-MST Live instrument console for the example reinforced-concrete survey. Orbit the detector, use the camera presets, step through cosmic muons, and inspect the scattering-density slices. **Survey overlay** places the selected muon in survey coordinates alongside the planned regions of interest (ROIs). Both views remember their camera while you switch between them.
2. In **Layout**, select a detector to edit its footprint, elevation and yaw. Drag a selected item to move it, or enter surveyed coordinates in millimetres. Use **Add object** for another detector, an ROI, a keep-clear box or a dimension. Open the survey file menu in the masthead and choose **New plan** to start an empty survey.
3. Use **Import CAD** for registered multipart OBJ or ASCII/binary STL files. Select the source units before importing. The importer retains shared coordinates and separate model components. Use a tessellated mesh export from CAD. The planner accepts up to 12,000 triangles per plan.
4. Select **Inspect events** from a detector or an exposure row to open that pair. The **Instrument** and **Survey overlay** switches share the selected fibre event, including its fitted tracks, cluster positions and PoCA. Choose **Review** to compare instrument changes, then **Apply and start new run** to commit them. To keep the current run, choose **Back**, then **Discard**. Offset arms and arbitrary CAD assemblies open in the survey overlay, which explains the available event model.
5. Open **Exposure**. The planner pairs every upper panel with each lower panel beneath it. Enter the deployment duration and local flux assumptions to see the expected coincidences for each pair and region of interest (ROI).
6. In **Field drawing**, set the section line and north direction. Choose the sheet size, plan scale, section scale and layers. Export **SVG** or **PNG**, or use **Print / PDF** with landscape paper at 100% to preserve the stated scales. Check the scale bar on the physical print.
7. In the survey file menu, **Save plan** downloads editable JSON with the geometry, fields and drawing preferences. **Open plan** restores it on another device. The working draft is also saved in the current browser when space is available. The Undo action in the file menu names the change it will reverse.

Plan files include the setup and marked regions with their source fits. The accumulated event sample lives in the current tab. A temporary zero rate or an incompatible preview suspends it. Restore the original detector pair, origin and settings to resume. Starting a different run or reloading the page clears the sample.

### From a muon to a field plan

In the example survey, open **Events**, pause on a reconstructed muon and select **Preview ROI in survey** for an eligible fit. This opens **Survey overlay** with the region action focused. Compare the simulated path with the two fitted segments. Use **Previous** and **Next** to browse the event history. **Add 50 mm ROI** creates an editable cube at a fitted PoCA inside the structure bounds and between the arms. The survey revision advances when you add the region. In **Exposure**, read the expected coincidences through that ROI, or select **Inspect events** on another detector pair. **Field drawing** uses the same volumes for the field team.

| Event source | Applies to | Readouts |
| --- | --- | --- |
| SciFi fibre simulation | A compatible, verified slab and pair of co-aligned, symmetric tracking arms | Transported muon path, digitized one-dimensional fibre clusters, incoming and outgoing fits, angular deflection and PoCA |
| Geometric coincidence | Downward crossings of any valid upper/lower pair, including displaced or yawed detectors and imported CAD scenes | Straight sampled ray, panel intersections, zenith angle and crossed ROIs |

The geometric view samples conditional on crossing the selected panels. The fibre view uses the existing cosmic-ray generator and detector response and normally selects a reconstructed event for inspection. Playback speed is an interface setting. **Exposure** supplies the separate geometric counting-rate forecast. A single fitted PoCA can guide a region selection, while defect assessment requires many events and a reconstruction analysis.

The layout and instrument parameters are included in saved plans. Earlier version 1 plans still open. The workspace reports when it can use baseline readout assumptions or when custom geometry calls for geometric events. The recent event history and camera are session state.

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

## How the workspace works

| Module | Responsibility |
| --- | --- |
| [Geometry and plan files](planner/model.js) | Validates the versioned plan, applies source-unit conversions and builds the scene from the live telescope or imported geometry. X and Y are horizontal, and Z increases upward. |
| [Scene](planner/scene.js) and [object editor](planner/editor.js) | Project the same metric objects into an orbitable canvas or edit them numerically. Picking resolves a surface point in world coordinates. |
| [Event controller](planner/events.js), [fibre engine](planner/instrument-core.js) and [geometry sampler](planner/event-geometry.js) | Select a pair in the active survey, validate its instrument geometry, and render either a seeded fibre-response event or a geometric coincidence in the survey frame. The detailed instrument uses the same fibre engine. |
| [Pair acceptance](planner/physics.js) and [exposure view](planner/exposure.js) | Integrate straight rays between active rectangles, intersect ray segments with ROIs and scale the results to the selected exposure. A module worker keeps geometry calculations off the UI thread when available. |
| [Field drawing](planner/drawing.js) | Projects the layout and intersects boxes and triangles with a selected vertical section. The SVG stores physical page dimensions and is the source for the raster and print exports. |
| [Workspace](planner/app.js) | Keeps the model, scene selection, detector pairing, drawing settings, undo and local persistence in sync. |

Each simulated tracker arm becomes **one horizontal effective plane** at the mean of its superlayer midplanes. In the default live telescope, the active area is 500 × 500 mm on each arm and the effective midplanes are 754 mm apart. The fibre event engine resolves the individual layers within each arm. Cluster markers use the measured coordinate across a fibre and the simulated position along it.

The forecast integrates a configurable vertical intensity with an approximate cos²θ angular distribution over both finite apertures. It includes geometrical projection, pair efficiency and a user-supplied site transmission factor. Material labels do not determine this factor. A pair contributes to the combined ROI count once when its ray segment intersects any ROI. A muon crossing several pairs can produce several coincidences. The pair integral uses adaptive quadrature. For centre-plane separation H and horizontal displacement r, the kernel H⁴/(H²+r²)³ is the planar Laplacian of [log(1+r²/H²) + r²/(H²+r²)]/8. Integrating over the two rectangular boundaries reduces the numerical work. Direct aperture quadrature avoids cancellation at large distances. Counts through partial ROIs use adaptive sampling. A full-coverage ROI inherits the pair’s integration error. The numerical error estimate excludes uncertainty in site flux, transmission and detector response. A site count prediction requires measured flux or transmission and detector calibration. The separate Python research framework provides the transport and reconstruction studies.

[Sea-level muon intensity and angular distribution, Particle Data Group §30.3.1](https://pdg.lbl.gov/2022/reviews/rpp2022-rev-cosmic-rays.pdf)

### Reading the overlays

In the detector and slices, amber outlines mark voids and coral outlines mark section loss on the bottom reinforcement. Dashed lines distinguish rebar from the slab faces. Turning off the bottom mesh suspends section loss and keeps the requested settings. The density legend uses its own six calibrated stops.

The [viewport tokens](assets/styles/tokens.css) define the material overlays. [Survey and print colours](planner/visual-roles.js) distinguish the upper and lower arms, structures, inspection regions and exclusions. The field sheet embeds the print inks and uses separate dash patterns for ROI and exclusion boundaries.

## Run locally and verify

Serve the repository root with any static HTTP server. The original instrument uses Three.js for WebGL rendering. A Canvas renderer draws the detector assemblies and event overlays on devices without WebGL. The shared survey scene, event sources and planning tools use native browser modules.

```sh
python -m http.server 8000
```

Open `http://localhost:8000/` for Events or `http://localhost:8000/planner/#layout` for Layout. Run the model and physics regression tests with Node.js 20 or newer.

```sh
node --test tests/*.test.mjs
```

The tests cover registered CAD assemblies, finite-area numerical reference calculations, close- and far-field acceptance, rotated panels, overlapping ROIs, exclusion contact and portable-plan round-tripping. The event tests also cover seeded replay against the fibre engine, survey translations, pair sampling, and ROI classification.

Run `node tests/verify-transport.mjs` for a longer comparison of display and batch transport over 230,000 matched seeds covering the baseline, narrow and ganged setups.

## Verified revisions

- **v2.1** — Adaptive ROI integration and error reporting, forecast validation, reinforcement containment, fibre pitch consistency and cancellable reconstruction updates. Image arrays use a 64 MiB budget. Oversized grids use the smallest fitting coarser integer voxel with visible feedback. Legacy layouts with incompatible reinforcement remain available for geometric inspection.
- **v2.2** — Linked arm spacing follows the detector coordinates. Clearance checks cover the whole stack, per-face allowances, detector overlaps and exclusion volumes. Drawings distinguish projected and spatial lengths, list off-section dimensions, preserve section edits and require a draft override for clipped exports. Verify actual frames and cable routes against measured allowances.
- **v2.3** — Survey IDs and increasing revisions follow each applied change into forecasts, portable plans and drawing title blocks. Set the coordinate datum in the survey menu. Use **Mark reviewed** after checking the geometry, assumptions and sheet. Edits return the survey to draft. Resolve edited instrument settings with **Review**, **Apply setup to survey** or **Discard**. Use Ctrl/Cmd+Z outside edit fields to reverse an action. The two most recent local revisions per survey are recoverable as copies while browser storage is available. Save a separate copy when a competing tab advances the revision. Download JSON when the device cannot store a draft.
- **v2.4** — The instrument and survey overlay identify events by detector pair, seed (S for fibre simulation, G for geometric sampling) and trial (T). Phone controls sit beside the detector scene. Layout offers an inline position inspector. Use **Plan** or **Section** to pan through the drawing at label size, or open **Dimensions** to read values without zooming. Shared colour tokens cover the workspace and standalone instrument.
- **v2.5** — Focus the detector canvas to use shortcuts. Reset requires confirmation. Keyboard users can enter coordinates during any pick and return to the trigger with Escape. Both instrument entry points respect reduced motion. A paused, settled view sleeps until an interaction, simulation update or resize requires another frame.
- **v2.6** — Portable plans restore the selected detector pair. Review checks the sheet bounds. A storage failure during conflict recovery preserves the separate copy and keeps drawing export on hold.

- **v2.7.1** — Field review checks detector visibility, pending north and exposure edits, stack spans and clearance against structures. Overlapping mesh bounds require a clearance check and keep the drawing in draft. Revisions carry a unique key and parent reference. Compare the full keys when two teams edit separate copies of the same survey.
- **v2.7.2** — Adaptive pair integration resolves reflected and offset layouts. If the estimated numerical error exceeds 1%, the forecast flags the unresolved result.
- **v2.7.3** — Next pauses both displays. Replay a recent trace without adding it to the run. The imaging controls reject reversed angular limits. You can stop accumulation while keeping stored tracks. Regions placed at a fitted PoCA retain the original event and coordinates through edits and portable handover.
- **v2.7.4** — The survey overlay groups the active fit, replay controls and region placement on phones. The new region receives focus and has a local Undo. Open the event ID for definitions and instructions. Field drawings show the revision and review state beside export, with dimension links to the readable sheet view.
- **v2.7.5** — The survey scene names the selected detector pair. Imaging distinguishes a single reconstructed point from multiple points. Replaying a marked fit reopens its existing 50 mm region. Choose Duplicate in Layout to make a copy. Labels for regions with identical names include their zone numbers. The sheet links directly to review, and file errors appear beside Open plan.
- **v2.8.0-alpha.1** — Batch and display use the same scattering transport. Fits below the 0.001 mrad parallelism threshold retain direction and line distance. The instrument lists excluded fits separately and uses only localised points for imaging and ROI placement. The exposure solver distinguishes a geometrically impossible crossing from an unresolved estimate.
- **v2.8.0-alpha.2** — Review beside the drawing checks the current datum, scales, exposure inputs and visible layers. Hidden populated layers keep exports in draft. Reviewed copies carry a content checksum. Opening an altered or older unverified issue starts a linked draft. Use HTTPS or localhost for review. Crowded region labels continue in a schedule. PNG exports record physical density at 300 ppi.
- **v2.8.0-beta.1** — Compare applied and edited instrument settings before committing a survey. Type dimensions next to the sliders. Review shows when a requested void or corrosion position was adjusted to fit the slab. Discard restores the active setup. Use Keyboard shortcuts beside playback to focus the detector. Mark ROI in survey carries the current pair, seed and trial to the survey overlay. Slab and survey positions share 0.001 mm display increments.
- **v2.8.0** — Read labels enlarges the field sheet to a minimum 16 px label size. Fit width returns to the overview. Slice colours and legend positions share the same six stops. Captions and units remain legible on narrow phones. Losing WebGL pauses playback and stops any batch, keeping the current event and stored tracks. After the portable detector draws, use Play or Next event to continue in that view.
- **v2.9.0-alpha.1** — Detector edits pause the active run. Review compares the proposed geometry and states the reset cost. Discard keeps the accumulated image, counters, camera and replay history. Only a confirmed setup starts a new run.
- **v2.9.0-alpha.2** — Transport rejects backward layer intersections. Region classification uses every simulated step, with fewer points drawn for interactive rendering. The path estimator clips each fitted arm to the grid and integrates the exact chord between voxel faces.
- **v2.9.0-beta.1** — Plan and Section share a colour scale by default, with independent ranges available for inspection. Each slice reports its qualifying bins and actual thickness. Empty slices offer accumulation. The minimum point count applies to a pooled slice bin or a single 3D voxel.
- **v2.9.0-beta.2** — Layout shows conflicts and undo controls at the edited field. Invalid entries stay available for correction or restoration. Review and issued sheets show the valid pair count and scope. Exposure distinguishes a missing pair from a computed zero. Read labels centres the selected dimension or Plan, schedules paginate without truncating names, and enlarged controls leave the instrument reachable.
- **v2.9.0-rc.1** — Previous and Next walk the last three instrument events before Next generates a fresh event. Replay preserves run totals. Fitted angles use two decimals across views and retain full precision in the survey. The inspector groups measurements by task and exposes the event glossary. Mobile headers show the survey ID and revision. Empty plans link to Layout and survey switches have a consistent Undo action.
- **v2.9.0-rc.2** — Interactive events borrow the simulator without advancing or rewinding the batch sequence. The angular KPI and histogram pool x and y residuals for up to 10,000 accepted tracks. The cloud, slices and 3D frame use the same voxel boundaries. Ties at the mesh limit are sampled across the image, with drawn and qualifying counts shown.
- **v2.9.0-rc.3** — Count fibres at exact pitch boundaries, suspend bottom-bar corrosion when its mesh is absent, and clip the stopping step to the remaining muon range.
- **v2.9.0-rc.4** — Keep a run through zero exposure, reopening a matching plan and reversible geometry changes. Protect drafts, make presets atomic and put scale recovery beside exports.
- **v2.9.0** — Keep the applied detector in view while editing, bring playback beside the survey, clarify ROI creation, and identify the active site on phones. Group object and file actions by task. Reuse number formatters and compute the angular distribution on demand. Survey and field sheet colours share named roles.

### Browser acceptance

With Python Playwright and Chromium installed, run `python tests/workspace.py`. Set `CHROMIUM_PATH` to use an existing Chromium executable. The tests serve the repository on loopback and exercise the portable renderer in isolated browser profiles. They cover a second operator reopening a survey, invalid inputs, blocked exports, detector pair selection, event identity, keyboard recovery and concurrent edits when storage fills.

For a WebGL check, pause on a reconstructed event, let the animation finish and inspect the rendering timeline. Change the camera and advance one event. Check that both actions refresh the view and that drawing stops again while idle. Before field use, check the measured installation envelope and survey datum, compare modelled counts with a calibrated run, and measure the scale bar on the intended A3 or A4 printer at 100%.
