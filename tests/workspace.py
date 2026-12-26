"""Browser acceptance checks for the static SciFi workspace.

Run with Python Playwright and Chromium. Set CHROMIUM_PATH to use a local
Chromium binary. Each case starts with an isolated browser storage area.
"""
import functools
import json
import os
import re
import threading
import unittest
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


class Workspace(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        root = Path(__file__).resolve().parents[1]
        handler = functools.partial(Handler, directory=str(root))
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        cls.addClassCleanup(server.server_close)
        cls.base = f"http://127.0.0.1:{server.server_port}"
        threading.Thread(target=server.serve_forever, daemon=True).start()
        cls.addClassCleanup(server.shutdown)
        automation = sync_playwright().start()
        cls.addClassCleanup(automation.stop)
        cls.browser = automation.chromium.launch(
            executable_path=os.getenv("CHROMIUM_PATH"),
            args=["--disable-webgl", "--disable-gpu"],
        )
        cls.addClassCleanup(cls.browser.close)

    def setUp(self):
        self.errors = []

    def tearDown(self):
        self.assertEqual(self.errors, [])

    def workspace(self, route="/", width=1440, height=900):
        page = self.browser.new_page(
            viewport={"width": width, "height": height},
            is_mobile=width <= 844,
            has_touch=width <= 844,
            reduced_motion="reduce",
        )
        self.addCleanup(page.close)
        page.on("pageerror", lambda error: self.errors.append(str(error)))
        page.goto(self.base + route)
        return page

    def download(self, page, selector):
        with page.expect_download() as result:
            page.click(selector)
        return result.value.path().read_bytes()

    def test_instrument_to_field_sheet(self):
        page = self.workspace()
        frame = page.frame_locator("#live-frame")
        expect(frame.locator("#play")).to_have_text("Play")
        frame.locator(".tune summary").first.click()
        frame.locator("#p_gap").fill("200")
        page.click("#drawing-tab")
        expect(page.locator("#edited-setup")).to_be_visible()
        expect(page.locator("[data-act=svg]")).to_be_disabled()
        page.click("#apply-live-setup")
        expect(page.locator("#comparison-reset")).to_contain_text("starts a new run")
        page.click("#comparison-apply")
        expect(page.locator("#edited-setup")).to_be_hidden()

        page.click("#exposure-tab")
        transmission = page.locator(".exp-input").last
        transmission.fill("120")
        expect(page.locator(".exp-metrics")).to_be_hidden()
        transmission.fill("70")
        transmission.press("Enter")
        expect(page.locator(".exp-assumptions")).to_contain_text("70%")
        forecast = page.locator(".exp-value").first.inner_text()

        page.click("#drawing-tab")
        page.locator(".fd-details summary").click()
        for index in (1, 3):
            page.fill(f'[data-xy="{index}"]', "-250")
        page.select_option("[data-key=paper]", "A4")
        expect(page.locator('[data-xy="1"]')).to_have_value("-250")
        expect(page.locator("[data-act=svg]")).to_be_disabled()
        page.click("[data-act=section]")
        page.select_option("[data-key=planScale]", "1")
        for action in ("svg", "png", "print"):
            expect(page.locator(f"[data-act={action}]")).to_be_disabled()
        expect(page.locator("#fd-export-reason")).to_contain_text("Plan exceeds sheet")
        page.locator(".fd-export-warning button").press("Enter")
        expect(page.locator("[data-act=svg]")).to_be_focused()
        page.select_option("[data-key=sectionScale]", "1")
        expect(page.locator("#fd-scale-reason")).to_contain_text("Section exceeds sheet")
        page.locator(".fd-scale-warning button").press("Enter")
        expect(page.locator("[data-key=sectionScale]")).to_be_focused()
        expect(page.locator("[data-act=svg]")).to_be_enabled()
        page.click("#survey-trigger")
        data = self.download(page, "#save-plan")
        saved = json.loads(data)
        self.assertEqual(saved["settings"]["transmission"], 0.7)
        self.assertEqual(saved["drawing"]["section"][0][1], -250)
        self.assertEqual(saved["issue"]["state"], "draft")

        # A second operator opens a portable copy in a fresh profile.
        other = self.workspace("/planner/#layout")
        other.set_input_files("#plan-file", {
            "name": "handover.plan.json", "mimeType": "application/json", "buffer": data,
        })
        expect(other.locator("#message")).to_contain_text("Opened")
        other.click("#exposure-tab")
        expect(other.locator(".exp-value").first).to_have_text(forecast)
        expect(other.locator(".exp-assumptions")).to_contain_text("70%")
        other.click("#drawing-tab")
        svg = self.download(other, "[data-act=svg]").decode()
        issue = saved["issue"]
        for label in ("954 mm", "DRAFT", issue["id"], issue["date"], issue["datum"], f'Rev {issue["revision"]}'):
            self.assertIn(label, svg)
        self.assertNotIn("754 mm", svg)

    def test_review_requires_applied_inputs_and_visible_detectors(self):
        page = self.workspace("/planner/#exposure")
        efficiency = page.locator(".exp-input").nth(2)
        efficiency.fill("120")
        efficiency.press("Tab")
        expect(efficiency).to_have_attribute("aria-invalid", "true")
        error = page.locator(".exp-error:visible")
        expect(error).to_have_count(1)
        expect(error).to_have_attribute("id", efficiency.get_attribute("aria-describedby"))
        expect(error).to_contain_text("100")
        page.click("#drawing-tab")
        expect(page.locator("[data-act=svg]")).to_be_disabled()
        page.click("#survey-trigger")
        for selector in ("#save-plan", "#review-plan"):
            expect(page.locator(selector)).to_be_disabled()
        page.click("#fix-review")
        expect(efficiency).to_be_focused()
        expect(efficiency).to_have_value("120")
        page.get_by_text("Restore applied values").click()
        expect(efficiency).to_have_value("100")
        expect(error).to_have_count(0)
        page.click("#drawing-tab")
        page.click(".fd-details summary")
        north = page.locator("[data-key=northDeg]")
        north.fill("45")
        north.press("Tab")
        north.fill("")
        north.press("Tab")
        for action in ("svg", "png", "print"):
            expect(page.locator(f"[data-act={action}]")).to_be_disabled()
        page.click("#survey-trigger")
        expect(page.locator("#review-plan")).to_be_disabled()
        page.click("#fix-review")
        expect(north).to_be_focused()
        page.click("[data-act=restore-north]")
        expect(north).to_have_value("45")
        page.uncheck("[data-layer=panels]")
        page.click("#survey-trigger")
        expect(page.locator("#review-plan")).to_be_disabled()
        page.keyboard.press("Escape")
        svg = self.download(page, "[data-act=svg]").decode()
        self.assertIn("Hidden layers · Detectors", svg)
        self.assertIn("DRAFT", svg)
        self.assertNotIn(">Upper</text>", svg)
        page.click("#survey-trigger")
        page.click("#new-plan")
        expect(page.locator("#review-plan")).to_be_disabled()

    def test_field_review_scope_and_mobile_section_feedback(self):
        page = self.workspace("/planner/#drawing", 390, 844)
        page.click(".fd-details summary")
        page.fill('[data-xy="2"]', "-500")
        page.click('[data-act="section"]')
        endpoint = page.locator('[data-xy="2"]')
        expect(endpoint).to_be_focused()
        expect(endpoint).to_have_attribute("aria-describedby", "section-error")
        expect(page.locator("#section-error")).to_be_in_viewport()
        expect(page.locator("[data-act=svg]")).to_be_disabled()
        page.click('[data-act="discard"]')
        expect(page.locator("#section-error")).to_be_hidden()
        page.uncheck("[data-layer=zones]")
        page.click(".fd-review")
        expect(page.locator(".fd-review-hold")).to_contain_text("ROI and exclusions (2)")
        expect(page.locator(".fd-omitted")).to_contain_text("Bench access strip")
        expect(page.locator(".fd-approve")).to_be_disabled()
        expect(page.locator("#review-plan")).to_be_disabled()
        self.assertIn("DRAFT", self.download(page, "[data-act=svg]").decode())
        page.click(".fd-restore")
        expect(page.locator(".fd-approve")).to_be_enabled()
        expect(page.locator(".fd-summary")).to_contain_text("Bench access strip")
        expect(page.locator(".fd-summary")).to_contain_text("North 0°")
        expect(page.locator(".fd-summary")).to_contain_text("Transmission 100%")

    def test_reviewed_file_requires_matching_contents(self):
        page = self.workspace("/planner/#drawing")
        page.on("dialog", lambda d: d.accept())
        page.click("#survey-trigger")
        page.click("#review-plan")
        reviewed = json.loads(self.download(page, "#save-plan"))
        source = reviewed["issue"]
        self.assertEqual(source["state"], "reviewed")
        for edited in (False, True):
            with self.subTest(edited=edited):
                if edited:
                    reviewed["drawing"]["northDeg"] = 90
                    reviewed["settings"]["days"] = 30
                other = self.workspace("/planner/#layout")
                other.set_input_files("#plan-file", {
                    "name":"handover.json", "mimeType":"application/json",
                    "buffer":json.dumps(reviewed).encode(),
                })
                expect(other.locator("#message")).to_contain_text("Opened")
                other.click("#drawing-tab")
                label = "DRAFT" if edited else "REVIEWED"
                expect(other.locator(".fd-issue")).to_contain_text(label)
                other.reload()
                expect(other.locator(".fd-issue")).to_contain_text(label)
                other.click("#survey-trigger")
                issue = json.loads(self.download(other, "#save-plan"))["issue"]
                if edited:
                    self.assertEqual(issue["revision"], source["revision"] + 1)
                    self.assertEqual(issue["parentRevisionId"], source["revisionId"])
                    self.assertNotEqual(issue["revisionId"], source["revisionId"])
                else:
                    self.assertEqual(issue, source)
                svg = self.download(other, "[data-act=svg]").decode()
                self.assertIn(label, svg)
                self.assertIn(issue["revisionId"], svg)
                other.close()

    def test_independent_handoffs_have_distinct_sheet_keys(self):
        page = self.workspace("/planner/#layout")
        page.click("#survey-trigger")
        original = self.download(page, "#save-plan")
        keys = []
        for angle in ("45", "60"):
            other = self.workspace("/planner/#layout")
            other.on("dialog", lambda d: d.accept())
            other.set_input_files("#plan-file", {
                "name": "survey.json", "mimeType": "application/json", "buffer": original,
            })
            expect(other.locator("#message")).to_contain_text("Opened")
            other.click("#drawing-tab")
            other.click(".fd-details summary")
            other.fill("[data-key=northDeg]", angle)
            other.press("[data-key=northDeg]", "Tab")
            other.click("#survey-trigger")
            other.click("#review-plan")
            saved = json.loads(self.download(other, "#save-plan"))
            issue = saved["issue"]
            self.assertEqual(issue["revision"], 3)
            self.assertEqual(issue["state"], "reviewed")
            with other.expect_download() as result:
                other.click("[data-act=svg]")
            svg = result.value.path().read_text()
            self.assertIn(issue["revisionId"], result.value.suggested_filename)
            self.assertIn(issue["revisionId"], svg)
            self.assertIn(issue["parentRevisionId"], svg)
            self.assertIn(f"North {angle}°", svg)
            keys.append(issue["revisionId"])
        self.assertNotEqual(*keys)

    def test_setup_comparison_and_discard(self):
        page = self.workspace(width=844, height=390)
        page.on("dialog", lambda dialog: dialog.accept())
        frame = page.frame_locator("#live-frame")
        expect(frame.locator("#play")).to_have_text("Play")
        page.click("#survey-trigger")
        page.click("#review-plan")
        expect(page.locator("#issue-details")).to_contain_text("reviewed")
        reviewed = page.locator("#issue-details").text_content()
        page.keyboard.press("Escape")
        frame.locator(".tune summary").first.click()
        width = frame.locator("#n_detX")
        width.fill("505")
        width.press("Enter")
        expect(frame.locator("#n_detX-feedback")).to_be_visible()
        expect(frame.locator("#p_detX")).to_have_value("500")
        width.fill("510")
        width.press("Enter")
        expect(frame.locator("#p_detX")).to_have_value("510")
        expect(page.locator("#edited-setup")).to_contain_text("500 → 510 mm")
        expect(page.locator("#message")).to_be_hidden()
        expect(page.locator("#live-status")).to_be_empty()
        self.assertGreaterEqual(page.locator("#live-frame").bounding_box()["height"], 195)
        page.click("#review-setup")
        page.locator("#comparison-changes button").click()
        expect(width).to_be_focused()
        page.click("#discard-setup")
        expect(page.locator("#edited-setup")).to_be_hidden()
        expect(page.locator("#undo-last")).to_be_hidden()
        self.assertEqual(reviewed, page.locator("#issue-details").text_content())
        frame.locator(".tune summary").first.click()
        for field in ("#n_detX", "#n_detY"):
            frame.locator(field).fill("520")
            frame.locator(field).press("Tab")
        page.click("#apply-live-setup")
        expect(page.locator("#comparison-changes tr")).to_have_count(2)
        page.click("#comparison-apply")
        expect(page.locator("#issue-details")).to_contain_text("draft")
        expect(page.locator("#undo-last")).to_have_text("Undo instrument setup")

    def test_pending_edit_at_double_text_size(self):
        page = self.workspace(width=844, height=390)
        frame = page.frame_locator("#live-frame")
        frame.locator(".tune summary").first.click()
        width = frame.locator("#n_detX")
        width.fill("510")
        width.press("Enter")
        expect(page.locator("#edited-setup")).to_be_visible()
        for root in (page, frame):
            root.locator("html").evaluate('node => node.style.fontSize = "200%"')
        for w, h in [(844, 390), (667, 375), (390, 844), (320, 568)]:
            with self.subTest(width=w):
                page.set_viewport_size({"width": w, "height": h})
                self.assertGreaterEqual(page.locator("#live-frame").bounding_box()["height"], 200)
                for root in (page, frame):
                    self.assertLessEqual(root.locator("html").evaluate("node => node.scrollWidth"), w)
                for button in page.locator(".modes button:visible").all():
                    self.assertTrue(button.evaluate("node => node.scrollWidth <= node.clientWidth + 1"))
                width.scroll_into_view_if_needed()
                expect(width).to_be_in_viewport()
        page.click("#discard-setup")
        expect(width).to_have_value("500")

    def test_guide_keeps_active_run(self):
        page = self.workspace()
        frame = page.frame_locator("#live-frame")
        frame.locator("#step").click()
        event = frame.locator("#evn")
        totals = frame.locator("#nev")
        expect(totals).to_contain_text("2 tracks")
        selected = event.text_content()
        counts = totals.text_content()
        page.context.route("https://github.com/**", lambda route: route.fulfill(body="Workspace guide"))
        with page.expect_popup() as opened:
            page.locator(".guide-link").click()
        opened.value.close()
        expect(event).to_have_text(selected)
        expect(totals).to_have_text(counts)

    def test_focused_roi_handoff(self):
        page = self.workspace(width=390, height=844)
        frame = page.frame_locator("#live-frame")
        frame.locator("#shortcuts").click()
        expect(frame.locator("#playback-keys")).to_be_visible()
        frame.locator("#focus-detector").click()
        canvas = frame.locator("canvas[aria-keyshortcuts]:visible")
        expect(canvas).to_be_focused()
        canvas.press("n")
        expect(frame.locator("#evn")).to_contain_text("S2674696762 · T32")
        selected = frame.locator("#evn").inner_text()
        expect(frame.locator("#kv")).to_contain_text("-12.193")
        expect(frame.locator("#survey-roi")).to_have_text("Preview ROI in survey")
        frame.locator("#survey-roi").click()
        expect(page.locator(".evt-number")).to_have_text(selected)
        expect(page.locator("#survey-revision")).to_have_text("R1")
        mark = page.locator(".evt-mark")
        expect(mark).to_have_text("Add 50 mm ROI")
        expect(mark).to_be_focused()
        expect(mark).to_be_in_viewport()
        mark.click()
        expect(page.locator("#survey-revision")).to_have_text("R2")
        expect(page.locator("#roi-added-status")).to_contain_text("R2 · 50 mm cube")
        expect(page.locator('#object-properties [aria-label="Centre X (mm)"]')).to_have_value("-12.193")

    def test_survey_playback_below_scene_with_pending_edit(self):
        page = self.workspace(width=1440, height=900)
        frame = page.frame_locator("#live-frame")
        expect(frame.locator("#play")).to_have_text("Play")
        play = page.locator("#event-transport .evt-play")
        for edited in (False, True):
            if edited:
                page.click("#instrument-mode")
                frame.locator(".tune summary").first.click()
                width = frame.locator("#n_detX")
                width.fill("510")
                width.press("Enter")
                expect(page.locator("#edited-setup")).to_be_visible()
            page.click("#survey-mode")
            expect(play).to_be_in_viewport(ratio=1)
            scene = page.locator(".viewport-card").bounding_box()
            self.assertGreaterEqual(play.bounding_box()["y"], scene["y"] + scene["height"])
        page.click("#review-setup")
        expect(page.locator("#comparison-reset")).to_contain_text("choose Back, then Discard")
        page.click("#comparison-back")
        page.click("#discard-setup")
        expect(page.locator("#edited-setup")).to_be_hidden()

    def test_short_screen_playback(self):
        for width, height in [(320, 568), (667, 375), (844, 390)]:
            with self.subTest(width=width):
                page = self.workspace(width=width, height=height)
                step = page.frame_locator("#live-frame").locator("#step")
                expect(step).to_be_visible()
                bounds = step.bounding_box()
                self.assertGreaterEqual(bounds["y"], 0)
                self.assertLessEqual(bounds["y"] + bounds["height"], height)
                self.assertLessEqual(page.evaluate("document.documentElement.scrollWidth"), width)
                page.close()

    def test_fit_to_sheet_on_touch_screens(self):
        for width, height in [(320, 568), (390, 844), (667, 375)]:
            with self.subTest(width=width):
                page = self.workspace(width=width, height=height)
                frame = page.frame_locator("#live-frame")
                guide = frame.locator(".event-guide summary")
                guide.press("Enter")
                expect(frame.locator(".event-guide dl")).to_contain_text("Monte Carlo")
                expect(frame.locator(".event-guide p")).to_contain_text("Add 50 mm ROI")
                guide.press("Enter")
                frame.locator("#step").tap()
                page.tap("#survey-mode")
                mark = page.locator(".evt-mark")
                expect(mark).to_be_in_viewport(ratio=1)
                mark.tap()
                added = page.locator("#roi-added-status")
                expect(added).to_be_focused()
                expect(added).to_contain_text("Added PoCA ROI")
                undo = page.locator("#undo-roi")
                expect(undo).to_be_in_viewport(ratio=1)
                page.keyboard.press("Tab")
                expect(undo).to_be_focused()
                undo.press("Enter")
                expect(added).to_be_hidden()
                page.tap("#events-tab")
                page.tap("#survey-mode")
                page.locator(".evt-controls select").last.select_option("geometry")
                expect(mark).to_be_visible()
                expect(mark).to_be_disabled()
                expect(page.locator("#roi-eligibility")).to_contain_text("Add object in Layout")
                page.tap("#exposure-tab")
                inspect = page.locator(".exp-inspect").first
                expect(inspect).to_be_visible()
                self.assertGreaterEqual(inspect.bounding_box()["height"], 44)
                page.tap("#drawing-tab")
                expect(page.locator(".fd-issue")).to_contain_text("DRAFT")
                toggle = page.locator("[data-toggle-zoom]")
                expect(toggle).to_have_text("Read labels")
                toggle.tap()
                expect(toggle).to_have_text("Fit width")
                minimum = page.locator(".fd-sheet svg text").evaluate_all("""labels => Math.min(
                    ...labels.map(label => {
                        const transform = label.getScreenCTM();
                        return parseFloat(getComputedStyle(label).fontSize) * Math.hypot(transform.a, transform.b);
                    })
                )""")
                self.assertGreaterEqual(minimum, 15.99)
                toggle.tap()
                expect(page.locator("[data-zoom]")).to_have_value("1")
                page.locator(".fd-dimension-list button").first.press("Enter")
                expect(page.locator(".fd-sheet")).to_be_focused()
                expect(page.locator(".fd-locator")).to_be_visible()
                expect(page.locator("[data-zoom]")).to_have_value("labels")
                self.assertLessEqual(page.evaluate("document.documentElement.scrollWidth"), width)
                page.close()

    def test_phone_survey_identity_and_empty_plan(self):
        page = self.workspace(width=320, height=568)
        frame = page.frame_locator("#live-frame")
        expect(frame.locator("#play")).to_have_text("Play")
        survey = page.locator("#survey-id")
        revision = page.locator("#survey-revision")
        expect(survey).to_be_visible()
        expect(revision).to_have_text("R1")
        original = survey.inner_text()
        self.assertEqual(len(original), 8)
        page.click("#layout-tab")
        expect(survey).to_be_visible()
        expect(survey).to_have_text(original)
        page.click("#survey-trigger")
        expect(page.locator("#issue-details")).to_contain_text(original)
        page.click("#new-plan")
        expect(survey).not_to_have_text(original)
        expect(page.locator("#undo")).to_have_text("Undo survey switch")
        expect(page.locator("#undo-last")).to_have_text("Undo survey switch")
        page.keyboard.press("Escape")
        page.click("#events-tab")
        expect(page.get_by_text("Add an upper detector above a lower detector to view events.")).to_have_count(1)
        page.get_by_role("button", name="Open Layout").click()
        expect(page.locator("#layout-tab")).to_have_attribute("aria-current", "page")
        page.click("#survey-trigger")
        page.click("#undo")
        expect(survey).to_have_text(original)

    def test_phone_navigation_and_event_identity(self):
        for width, height in [(320, 720), (390, 844)]:
            with self.subTest(width=width):
                page = self.workspace(width=width, height=height)
                frame = page.frame_locator("#live-frame")
                expect(frame.locator("#play")).to_have_text("Play")
                step = frame.locator("#step")
                bounds = step.bounding_box()
                self.assertLessEqual(bounds["y"] + bounds["height"], height)
                step.click()
                selected = frame.locator("#evn").inner_text()
                page.click("#survey-mode")
                expect(page.locator(".evt-number")).to_have_text(selected)
                controls = page.locator("#event-transport")
                expect(controls.locator(".evt-mobile-number")).to_have_text(selected)
                expect(controls.locator(".evt-mobile-fit")).to_contain_text("18.90 mrad")
                mark = controls.locator(".evt-mark")
                expect(mark).to_be_enabled()
                self.assertGreaterEqual(mark.bounding_box()["height"], 44)
                page.click("#instrument-mode")
                expect(frame.locator("#evn")).to_have_text(selected)
                page.click("#layout-tab")
                page.click(".edi-quick-edit")
                expect(page.locator("#object-properties")).to_be_visible()
                page.click(".edi-back")
                page.click("#drawing-tab")
                page.click("[data-toggle-zoom]")
                expect(page.locator("[data-zoom]")).to_have_value("labels")
                sheet = page.locator(".fd-sheet").bounding_box()
                plan = page.locator(".fd-sheet [data-frame=plan]").first.bounding_box()
                self.assertAlmostEqual(sheet["y"] + sheet["height"] / 2, plan["y"] + plan["height"] / 2, delta=3)
                self.assertLess(abs(sheet["x"] + sheet["width"] / 2 - plan["x"] - plan["width"] / 2), sheet["width"] / 2)
                self.assertTrue(page.locator(".fd-sheet").evaluate("""sheet => {
                    const box = sheet.getBoundingClientRect()
                    return [...sheet.querySelectorAll('[data-captions=plan] text')].some(text => {
                        const label = text.getBoundingClientRect()
                        return label.left >= box.left && label.right <= box.right &&
                            label.top >= box.top && label.bottom <= box.bottom
                    })
                }"""))
                page.click("[data-toggle-zoom]")
                expect(page.locator("[data-zoom]")).to_have_value("1")
                for view in ("plan", "section"):
                    page.click(f"[data-view={view}]")
                    expect(page.locator("[data-zoom]")).to_have_value("labels")
                    self.assertLessEqual(page.evaluate("document.documentElement.scrollWidth"), width)
                expect(page.locator(".fd-dimension-list")).to_contain_text("754")
                page.close()

    def test_reused_region_names_and_failed_import(self):
        page = self.workspace("/planner/#layout", 375, 812)
        page.click("#survey-trigger")
        page.set_input_files("#plan-file", {
            "name": "invalid.json", "mimeType": "application/json", "buffer": b"{",
        })
        expect(page.locator("#plan-error")).to_be_in_viewport()
        expect(page.locator("#plan-error")).to_contain_text(".plan.json")
        saved = json.loads(self.download(page, "#save-plan"))
        # A legacy survey predating revision keys can contain duplicate region names.
        del saved['issue']
        first = saved["zones"][0]
        first["name"] = "PoCA ROI 3"
        saved["zones"] = [first, {**first, "id": "other", "x": first["x"] + 10}]
        page.on("dialog", lambda dialog: dialog.accept())
        page.set_input_files("#plan-file", {
            "name": "old.plan.json", "mimeType": "application/json",
            "buffer": json.dumps(saved).encode(),
        })
        expect(page.locator("#message")).to_contain_text("Opened")
        page.click("#events-tab")
        page.click("#survey-mode")
        page.locator(".evt-mark").click()
        expect(page.locator("#roi-added-status")).to_contain_text("PoCA ROI 4")
        page.click("#events-tab")
        page.click("#survey-mode")
        expect(page.locator(".evt-mark")).to_have_text("View existing ROI")
        page.locator(".evt-mark").click()
        page.click("#exposure-tab")
        expect(page.locator(".exp-roi-title strong")).to_have_text([
            "Z1 · PoCA ROI 3", "Z2 · PoCA ROI 3", "PoCA ROI 4",
        ])
        page.click("#drawing-tab")
        page.click(".fd-review")
        expect(page.locator("#survey-file")).not_to_have_attribute("open", "")
        expect(page.locator(".fd-approve")).to_be_focused()
        page.click(".fd-approve")
        expect(page.locator(".fd-issue")).to_contain_text("REVIEWED")
        svg = self.download(page, "[data-act=svg]").decode()
        for label in ("REVIEWED", "Z1 · PoCA ROI 3", "Z2 · PoCA ROI 3", "PoCA ROI 4"):
            self.assertTrue(label in svg, f"Missing drawing label {label}")

    def test_portable_multidetector_selection(self):
        page = self.workspace("/planner/#layout")
        page.get_by_role("button", name="Add object").click()
        page.locator("#object-choices button").first.click()
        expect(page.locator("#panel-count")).to_have_text("3")
        page.click("#events-tab")
        page.click("#survey-mode")
        selector = ".evt-controls select"
        pair = page.locator(selector).first
        pair.select_option(index=1)
        selection = pair.input_value()
        label = pair.locator("option:checked").text_content()
        expect(page.locator("#scene-title")).to_have_text(label)
        page.click("#survey-trigger")
        data = self.download(page, "#save-plan")
        saved = json.loads(data)
        self.assertEqual(saved["selectedPair"]["upperId"], json.loads(selection)[0])
        other = self.workspace("/planner/#layout")
        other.set_input_files("#plan-file", {
            "name": "pair.plan.json", "mimeType": "application/json", "buffer": data,
        })
        expect(other.locator("#message")).to_contain_text("Opened")
        other.click("#events-tab")
        other.click("#survey-mode")
        expect(other.locator(selector).first).to_have_value(selection)
        expect(other.locator('#scene-title')).to_have_text(label)

    def test_conflicting_copy_when_storage_fills(self):
        for quota_first in (False, True):
            with self.subTest(quota_first=quota_first):
                self.check_conflict(quota_first)

    def check_conflict(self, quota_first):
        context = self.browser.new_context(reduced_motion="reduce")
        self.addCleanup(context.close)
        first, second = context.new_page(), context.new_page()
        for tab in (first, second):
            tab.on("pageerror", lambda error: self.errors.append(str(error)))
            tab.goto(self.base + "/planner/#layout")
            tab.wait_for_selector("#scene canvas")

        def rename(tab, name):
            tab.click("#survey-trigger")
            tab.fill("#plan-name", name)
            tab.press("#plan-name", "Enter")
            tab.click("#drawing-tab")

        def fill_storage():
            second.evaluate("""() => {
                Storage.prototype.setItem = () => { throw new DOMException('Full', 'QuotaExceededError') }
            }""")

        if quota_first:
            fill_storage()
            rename(second, "Survey B")
            rename(first, "Survey A")
        else:
            rename(first, "Survey A")
            rename(second, "Survey B")
            fill_storage()
        expect(second.locator("#storage-warning")).to_contain_text("differs")
        second.click("#copy-plan")
        expect(second.locator("[data-act=svg]")).to_be_disabled()
        separate = json.loads(self.download(second, "#download-plan"))
        first.click("#survey-trigger")
        original = json.loads(self.download(first, "#save-plan"))
        self.assertNotEqual(original["issue"]["id"], separate["issue"]["id"])
        self.assertEqual(original["name"], "Survey A")
        self.assertEqual(separate["name"], "Survey B")

    def test_undo_after_reopening_the_same_survey(self):
        page = self.workspace("/planner/#layout")
        page.click("#survey-trigger")
        data = self.download(page, "#save-plan")
        name = json.loads(data)["name"]
        page.set_input_files("#plan-file", {"name":"copy.json", "mimeType":"application/json", "buffer":data})
        expect(page.locator("#message")).to_contain_text("Opened")
        if not page.locator("#plan-name").is_visible():
            page.click("#survey-trigger")
        page.fill("#plan-name", "Renamed survey")
        page.locator("#plan-name").press("Enter")
        expect(page.locator("#survey-revision")).to_have_text("R2")
        page.keyboard.press("Escape")
        page.keyboard.press("Control+z")
        expect(page.locator("#survey-revision")).to_have_text("R3")
        page.keyboard.press("Control+z")
        expect(page.locator("#storage-warning")).to_be_hidden()
        page.reload()
        expect(page.locator("#survey-name")).to_have_text(name)
        expect(page.locator("#survey-revision")).to_have_text("R4")

    def test_previous_replays_without_counting_an_event_twice(self):
        page = self.workspace()
        frame = page.frame_locator("#live-frame")
        previous = frame.get_by_role("button", name="Previous event")
        step = frame.get_by_role("button", name="Next event")
        event = frame.locator("#evn")
        expect(event).to_contain_text("T5")
        expect(previous).to_be_disabled()
        expect(frame.locator(".event-id")).to_contain_text("Event ID and terms")
        expect(frame.locator("#kv [scope=rowgroup]")).to_have_text(["Trajectory", "PoCA", "Material", "Readout"])
        expect(frame.locator("#kv [scope=row]")).to_have_count(12)
        expect(frame.locator("#trajectory-rows .v").nth(2)).to_have_text("21.42")
        expect(frame.locator("#log button").first).to_contain_text("21.42 mrad")
        page.click("#survey-mode")
        expect(page.locator(".evt-display")).to_contain_text("21.42 mrad")
        page.click("#instrument-mode")
        original = event.inner_text()
        step.click()
        second = event.inner_text()
        step.click()
        third = event.inner_text()
        page.click("#survey-mode")
        page.get_by_role("button", name="Previous", exact=True).click()
        expect(page.locator(".evt-number")).to_have_text(second)
        page.click("#instrument-mode")
        expect(event).to_have_text(second)
        step.click()
        expect(event).to_have_text(third)
        expect(frame.locator("#nev")).to_contain_text("3 tracks")
        frame.locator(".performance summary").click()
        counts = frame.locator("#nev")
        expect(counts).not_to_be_empty()
        total = counts.inner_text()
        previous.press("Enter")
        expect(event).to_have_text(second)
        previous.click()
        expect(event).to_have_text(original)
        expect(previous).to_be_disabled()
        step.click()
        expect(event).to_have_text(second)
        step.click()
        expect(event).to_have_text(third)
        expect(counts).to_have_text(total)
        expect(frame.locator("#log button")).to_have_count(3)
        step.click()
        fourth_seed = (20261001 + 3 * 0x9e3779b1) % (2 ** 32)
        expect(event).to_contain_text(f"S{fourth_seed} · T")
        expect(frame.locator("#log [aria-pressed=true]")).to_have_count(1)
        expect(counts).not_to_have_text(total)
        expect(frame.locator("#log button")).to_have_count(3)
        previous.click()
        expect(event).to_have_text(third)
        # The survey keeps a longer history than the three-row instrument log.
        page.click("#survey-mode")
        back = page.get_by_role("button", name="Previous", exact=True)
        back.click()
        back.click()
        expect(page.locator(".evt-number")).to_have_text(original)
        page.click("#instrument-mode")
        expect(event).to_have_text(original)
        step.click()
        fifth_seed = (fourth_seed + 0x9e3779b1) % (2 ** 32)
        expect(event).to_contain_text(f"S{fifth_seed} · T")
        expect(frame.locator("#nev")).to_contain_text("5 tracks")

    def test_frozen_steps_recent_replay_and_angle_window(self):
        page = self.workspace()
        frame = page.frame_locator("#live-frame")
        play = frame.locator("#play")
        event = frame.locator("#evn")
        expect(play).to_have_text("Play")
        play.click()
        frame.locator("#step").click()
        expect(play).to_have_text("Play")
        held = event.inner_text()
        page.wait_for_timeout(1250)
        expect(event).to_have_text(held)
        frame.locator("#step").click()
        expect(event).not_to_have_text(held)
        frame.locator(".log-section summary").click()
        row = frame.locator("#log button").nth(1)
        frame.locator(".performance summary").click()
        count = frame.locator("#nev").text_content()
        row.press("Enter")
        expect(event).to_have_text(held)
        expect(frame.locator("#nev")).to_have_text(count)
        expect(frame.locator("#badgeTxt")).to_contain_text("Replay")
        frame.locator(".tune summary").first.click()
        frame.locator("#tab-img").click()
        frame.locator("#p_thMin").fill("50")
        max_angle = frame.locator("#p_thMax")
        prior = max_angle.input_value()
        max_angle.fill("10")
        expect(frame.locator("#angle-feedback")).to_contain_text("Kept the applied window")
        expect(max_angle).to_have_value(prior)
        max_angle.fill("100")
        expect(frame.locator("#angle-feedback")).to_be_hidden()
        page.click("#survey-mode")
        expect(page.locator(".evt-number")).to_have_text(held)

    def test_poca_origin(self):
        page = self.workspace()
        frame = page.frame_locator('#live-frame')
        expect(frame.locator('#play')).to_have_text('Play')
        expect(frame.locator('#imgTag')).to_contain_text('1 PoCA point ·')
        frame.locator('#step').click()
        expect(frame.locator('#imgTag')).to_contain_text('2 PoCA points ·')
        event_id = frame.locator('#evn').inner_text()
        self.assertIn('S2674696762 · T32', event_id)
        page.click('#survey-mode')
        expect(page.locator('.evt-number')).to_have_text(event_id)
        page.locator('.evt-mark').click()
        x = page.locator('#object-properties [aria-label="Centre X (mm)"]')
        self.assertAlmostEqual(float(x.input_value()), -12.193, places=3)
        x.fill('-7.193')
        x.press('Enter')
        page.click('#survey-trigger')
        data = self.download(page,'#save-plan')
        saved = json.loads(data)
        roi = saved['zones'][-1]
        self.assertAlmostEqual(roi['x'],-7.193,places=3)
        other = self.workspace('/planner/#layout')
        other.set_input_files('#plan-file', {'name':'handover.plan.json','mimeType':'application/json','buffer':data})
        expect(other.locator('#message')).to_contain_text('Opened')
        other.locator('.edi-object').filter(has_text=roi['name']).click()
        expect(other.locator('#object-properties [aria-label="Centre X (mm)"]')).to_have_value('-7.193')
        expect(other.locator("#object-properties")).to_contain_text("18.90 mrad")
        origin = roi['provenance']
        self.assertEqual(origin['seed'],2674696762)
        self.assertEqual(origin['tries'],32)
        self.assertAlmostEqual(origin['poca'][0],-12.193,places=3)
        self.assertAlmostEqual(origin['thetaMrad'],18.899273774410045)
        other.get_by_role('button', name=re.compile('Replay', re.I)).first.click()
        expect(other.locator('.evt-number')).to_have_text(event_id)
        expect(other.locator('.evt-play')).to_have_text('Play')
        expect(other.locator('.evt-display')).to_contain_text('18.90 mrad')
        other.click('#instrument-mode')
        imported = other.frame_locator('#live-frame')
        expect(imported.locator('#play')).to_have_text('Play')
        expect(imported.locator('#evn')).to_have_text(event_id)
        other.click('#survey-trigger')
        reloaded = json.loads(self.download(other,'#save-plan'))
        self.assertEqual(reloaded['zones'][-1],roi)
        self.assertEqual(reloaded['issue'],saved['issue'])

    def test_local_collision_and_reversible_invalid_width(self):
        page = self.workspace("/planner/#layout", 390, 844)
        page.click(".edi-quick-edit")
        z = page.get_by_label("Centre Z (mm)", exact=True)
        expect(z).to_have_value("377")
        z.fill("0")
        z.press("Enter")
        conflict = page.locator(".edi-conflict")
        expect(conflict).to_contain_text("277 mm")
        expect(conflict.locator("[role=alert]")).to_be_in_viewport()
        conflict.get_by_role("button", name="All conflicts (3)").click()
        expect(page.locator("#conflicts")).to_be_focused()
        conflict.get_by_role("button", name="Undo").click()
        expect(z).to_have_value("377")
        expect(conflict).to_be_hidden()
        page.click(".edi-back")
        page.click(".edi-quick-add")
        page.click(".edi-choice.edi-roi")
        width = page.get_by_label("Width (mm)", exact=True)
        width.fill("50")
        width.press("Tab")
        expect(width).to_have_value("50")
        width.fill("-5")
        width.press("Tab")
        expect(width).to_have_value("-5")
        expect(width).to_have_attribute("aria-invalid", "true")
        expect(page.locator(".edi-error:visible")).to_contain_text("greater than 0 mm")
        page.click("#drawing-tab")
        expect(page.locator("[data-act=svg]")).to_be_disabled()
        page.click("#survey-trigger")
        expect(page.locator("#review-plan")).to_be_disabled()
        page.click("#fix-review")
        expect(width).to_be_focused()
        expect(width).to_have_value("-5")
        page.get_by_role("button", name="Restore Width (mm)").click()
        expect(width).to_have_value("50")
        expect(page.locator(".edi-error:visible")).to_have_count(0)
        page.click("#drawing-tab")
        expect(page.locator("[data-act=svg]")).to_be_enabled()

    def test_geometry_only_review_and_pair_recovery(self):
        page = self.workspace("/planner/#layout")
        page.on("dialog", lambda dialog: dialog.accept())
        page.click("#survey-trigger")
        page.click("#new-plan")
        page.keyboard.press("Escape")
        page.get_by_role("button", name="Add object").click()
        page.click(".edi-choice.edi-upper")
        expect(page.locator("#rate-value")).to_have_text("No valid pair")
        page.click("#drawing-tab")
        page.click(".fd-review")
        scope = "Geometry only · 0 valid pairs"
        expect(page.locator(".fd-summary")).to_contain_text(scope)
        expect(page.locator(".fd-approve")).to_have_text("Review geometry only")
        page.click(".fd-approve")
        expect(page.locator("#issue-details")).to_contain_text("reviewed")
        expect(page.locator("#issue-details")).to_contain_text(scope)
        svg = self.download(page, "[data-act=svg]").decode()
        self.assertIn("REVIEWED", svg)
        self.assertIn(scope, svg)
        page.click("#exposure-tab")
        expect(page.locator(".exp-no-pair")).to_contain_text("No valid pair")
        expect(page.locator(".exp-metrics")).to_be_hidden()
        page.get_by_role("button", name="Add lower detector").click()
        lower = page.locator(".edi-choice.edi-lower")
        expect(lower).to_be_focused()
        lower.press("Enter")
        expect(page.locator("#pair-count")).to_have_text("1")
        expect(page.locator("#issue-details")).to_contain_text("draft")
        page.click("#exposure-tab")
        expect(page.locator(".exp-no-pair")).to_be_hidden()
        expect(page.locator(".exp-metrics")).to_be_visible()
        transmission = page.get_by_label("Site transmission (%)")
        transmission.fill("0")
        transmission.press("Tab")
        expect(page.locator(".exp-value").first).to_have_text("0")
        expect(page.locator(".exp-value").last).to_have_text("0")
        expect(page.locator(".exp-no-pair")).to_be_hidden()

    def test_keyboard_edit_and_recovery(self):
        page = self.workspace("/planner/#layout")
        page.get_by_role("button", name="Add object").press("Enter")
        expect(page.locator("#object-choices button").first).to_be_focused()
        page.keyboard.press("Enter")
        expect(page.locator("#object-properties input[aria-label=Name]")).to_be_focused()
        place = page.get_by_role("button", name="Place in scene")
        place.press("Enter")
        expect(page.locator("#scene canvas")).to_be_focused()
        page.keyboard.press("Escape")
        expect(place).to_be_focused()
        place.press("Enter")
        page.keyboard.press("Tab")
        expect(page.locator("#numeric-pick")).to_be_focused()
        page.keyboard.press("Enter")
        expect(page.get_by_label("Centre X (mm)", exact=True)).to_be_focused()
        page.get_by_role("button", name="Remove", exact=True).press("Enter")
        expect(page.locator(".edi-object[aria-pressed=true]")).to_be_focused()
        page.keyboard.press("Control+z")
        expect(page.locator("#panel-count")).to_have_text("3")

    def test_geometry_preview_keeps_accumulated_run(self):
        page = self.workspace()
        frame = page.frame_locator("#live-frame")
        expect(frame.locator("#play")).to_have_text("Play")
        frame.locator("[data-cam=side]").click()
        frame.locator("#burst").click()
        expect(frame.locator("#burst-status")).to_contain_text("Batch complete", timeout=90000)
        frame.locator("#step").click()
        expect(frame.locator("#nev")).to_contain_text("5,002 tracks")
        expect(frame.locator("#evn")).to_contain_text("S2674696762 · T32")
        expect(frame.locator("#log button")).to_have_count(2)

        def run_state():
            return frame.locator("body").evaluate("""body => {
                const read = id => body.querySelector(id).textContent;
                return {
                    totals: read('#nev'), image: read('#imgTag'), event: read('#evn'),
                    camera: body.querySelector('[data-cam][aria-pressed=true]').dataset.cam,
                    history: [...body.querySelectorAll('#log button')].map(item => item.dataset.eventId)
                };
            }""")

        def slice_pixels():
            return frame.locator("#imgp canvas").evaluate_all("nodes => nodes.map(cv => cv.toDataURL())")

        original = run_state()
        pixels = slice_pixels()
        self.assertEqual(original["camera"], "side")
        self.assertEqual(len(pixels), 2)
        frame.locator(".tune summary").first.click()
        width = frame.locator("#n_detX")
        width.fill("510")
        width.press("Enter")
        expect(page.locator("#edited-setup")).to_contain_text("500 → 510 mm")
        expect(frame.locator("#step")).to_be_disabled()
        expect(frame.locator("#previous")).to_be_disabled()
        page.click("#review-setup")
        expect(page.locator("#comparison-changes")).to_contain_text("510 mm")
        page.click("#comparison-back")
        page.click("#discard-setup")
        expect(page.locator("#edited-setup")).to_be_hidden()
        expect(frame.locator("#play")).to_have_text("Play")
        expect(frame.locator("#evn")).to_have_text(original["event"])
        self.assertEqual(run_state(), original)
        self.assertTrue(slice_pixels() == pixels, "Discard changed the reconstructed slices")

        frame.locator(".tune summary").first.click()
        expect(width).to_have_value("500")
        frame.locator("#p_detX").press("ArrowRight")
        page.click("#apply-live-setup")
        warning = page.locator("#comparison-reset")
        expect(warning).to_contain_text("5,002 tracks")
        expect(warning).to_contain_text(original["totals"].split()[-2] + " trials")
        expect(warning).to_contain_text(original["image"].split()[0] + " image points")
        page.click("#comparison-back")
        self.assertEqual(run_state(), original)
        self.assertTrue(slice_pixels() == pixels, "Cancelled review changed the reconstructed slices")
        page.click("#apply-live-setup")
        page.click("#comparison-apply")
        expect(page.locator("#edited-setup")).to_be_hidden()
        expect(frame.locator("#nev")).to_contain_text(re.compile(r"^[01] tracks? ·"))
        expect(frame.locator("#imgTag")).to_contain_text("26 × 25")
        expect(page.locator("#undo-last")).to_have_text("Undo instrument setup")

    def test_edit_during_active_batch_retains_partial_counts(self):
        page = self.workspace()
        frame = page.frame_locator("#live-frame")
        expect(frame.locator("#play")).to_have_text("Play")
        frame.locator(".tune summary").first.click()
        burst = frame.locator("#burst")
        burst.click()
        expect(frame.locator("#burst-progress")).to_contain_text(re.compile(r"^[1-9]"))
        frame.locator("#p_detX").press("ArrowRight")
        expect(page.locator("#edited-setup")).to_contain_text("500 → 510 mm")
        expect(burst).to_contain_text("Accumulate")
        expect(burst).to_be_disabled()
        expect(frame.locator("#play")).to_have_text("Play")
        totals = frame.locator("#nev")
        expect(totals).to_contain_text(re.compile(r"^[1-9][\d,]* tracks ·"))
        kept = totals.text_content()
        kept_tracks = int(kept.split()[0].replace(",", ""))
        self.assertTrue(1 < kept_tracks < 5001)
        page.click("#discard-setup")
        expect(page.locator("#edited-setup")).to_be_hidden()
        expect(totals).to_have_text(kept)
        burst.click()
        expect(frame.locator("#burst-progress")).to_contain_text(re.compile(r"^[1-9]"))
        burst.click()
        expect(frame.locator("#burst-status")).to_contain_text("Batch stopped")
        expect(totals).not_to_have_text(kept)
        stopped = totals.text_content()
        self.assertGreater(int(stopped.split()[0].replace(",", "")), kept_tracks)
        frame.locator(".tune summary").first.click()
        frame.locator("#p_detX").press("ArrowRight")
        page.click("#discard-setup")
        expect(totals).to_have_text(stopped)

    def test_slice_support_and_linked_ranges(self):
        page = self.workspace()
        frame = page.frame_locator("#live-frame")
        expect(frame.locator("#play")).to_have_text("Play")
        plan = frame.locator("#cHi")
        section = frame.locator("#section-range")
        shared = frame.locator("#shared-scale")
        expect(shared).to_be_checked()
        bounds = re.compile(r"([\d,.]+)\s*[–—-]\s*([\d,.]+)")
        for label in (plan, section):
            expect(label).to_contain_text("No qualifying bins")
            expect(label).not_to_contain_text(bounds)
        for axis in ("z", "y"):
            expect(frame.locator(f"#{axis}-support")).to_contain_text("60 mm")

        frame.locator("#slice-accumulate").click()
        expect(frame.locator("#burst-status")).to_contain_text("Batch complete", timeout=90000)
        for label in (plan, section):
            expect(label).to_contain_text(bounds)
        linked = bounds.search(plan.inner_text()).groups()
        self.assertEqual(bounds.search(section.inner_text()).groups(), linked)
        shared.uncheck()
        expect(frame.locator("#cLo")).to_contain_text("Independent")
        self.assertNotEqual(bounds.search(plan.inner_text()).groups(), bounds.search(section.inner_text()).groups())
        shared.check()
        expect(frame.locator("#cLo")).not_to_contain_text("Independent")
        for label in (plan, section):
            self.assertEqual(bounds.search(label.inner_text()).groups(), linked)

        for axis in ("z", "y"):
            frame.locator(f"#{axis}Sl").press("Home")
            support = frame.locator(f"#{axis}-support")
            expect(support).to_contain_text("40 mm")
            expect(support).to_contain_text("clipped")

    def test_restore_exposure_draft_preserves_applied_forecast(self):
        for action, width in (("click", 1440), ("tap", 390), ("escape", 1440)):
            with self.subTest(action=action):
                page = self.workspace("/planner/#exposure", width, 844)
                transmission = page.get_by_label("Site transmission (%)")
                restore = page.get_by_role("button", name="Restore applied values")
                metrics = page.locator(".exp-metrics")
                expect(metrics).to_be_visible()
                original = metrics.inner_text()
                revision = page.locator("#forecast-revision")
                applied = revision.inner_text()
                for draft in ("60", "101"):
                    transmission.fill(draft)
                    expect(metrics).to_be_hidden()
                    if action == "escape":
                        transmission.press("Escape")
                    elif action == "tap":
                        restore.tap()
                    else:
                        restore.click()
                    expect(transmission).to_have_value("100")
                    expect(transmission).to_be_focused()
                    expect(metrics).to_be_visible()
                    self.assertEqual(metrics.inner_text(), original)
                    self.assertEqual(revision.inner_text(), applied)
                    expect(page.locator("#undo")).to_be_disabled()
                transmission.fill("60")
                transmission.press("Tab")
                expect(page.locator(".exp-assumptions")).to_contain_text("60% site transmission")
                expect(page.locator("#survey-revision")).to_have_text("R2")

    def test_duration_preset_replaces_draft_in_one_revision(self):
        for action, width in (("click", 1440), ("tap", 390), ("keyboard", 1440)):
            with self.subTest(action=action):
                page = self.workspace("/planner/#exposure", width, 844)
                duration = page.get_by_label("Exposure time (days)")
                preset = page.get_by_role("button", name="2 weeks")
                revision = page.locator("#survey-revision")
                expect(preset).to_be_visible()
                original_top = preset.bounding_box()["y"]
                duration.fill("12")
                self.assertEqual(preset.bounding_box()["y"], original_top)
                expect(page.locator(".exp-presets [aria-pressed=true]")).to_have_count(0)
                if action == "keyboard":
                    duration.press("Tab")
                    page.keyboard.press("Tab")
                    expect(preset).to_be_focused()
                    expect(revision).to_have_text("R1")
                    page.keyboard.press("Enter")
                elif action == "tap":
                    preset.tap()
                else:
                    preset.click()
                expect(duration).to_have_value("14")
                expect(revision).to_have_text("R2")
                expect(page.locator(".exp-metric-unit").first).to_have_text("over 14 days")
                expect(preset).to_have_attribute("aria-pressed", "true")

    def test_invalid_duration_clears_and_restores_preset(self):
        page = self.workspace("/planner/#exposure")
        duration = page.get_by_label("Exposure time (days)")
        day = page.get_by_role("button", name="1 day", exact=True)
        selected = page.locator(".exp-presets [aria-pressed=true]")
        expect(selected).to_have_text("1 day")
        active_color = day.evaluate("button => getComputedStyle(button).backgroundColor")
        duration.fill("0")
        expect(selected).to_have_count(0)
        self.assertNotEqual(day.evaluate("button => getComputedStyle(button).backgroundColor"), active_color)
        expect(duration).to_have_attribute("aria-invalid", "true")
        expect(page.locator(".exp-duration [role=alert]")).to_contain_text("greater than zero")
        expect(page.locator(".exp-metrics")).to_be_hidden()
        page.get_by_role("button", name="Restore applied values").click()
        expect(duration).to_have_value("1")
        expect(selected).to_have_text("1 day")
        expect(day).to_have_css("background-color", active_color)
        expect(page.locator(".exp-metrics")).to_be_visible()
        expect(page.locator("#survey-revision")).to_have_text("R1")


if __name__ == "__main__":
    unittest.main(verbosity=2)
