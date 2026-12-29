from playwright.sync_api import sync_playwright
import time
out = "/workspace/hackathons/flyio-hackmas/v2/demo/"
with sync_playwright() as pw:
    b = pw.chromium.launch()
    ctx = b.new_context(viewport={"width": 1440, "height": 900}, record_video_dir=out + "raw", record_video_size={"width": 1440, "height": 900})
    p = ctx.new_page()
    p.goto("http://127.0.0.1:8088/", wait_until="networkidle")
    p.wait_for_timeout(2500)
    p.click("#sweepBtn"); p.wait_for_timeout(3500)
    p.mouse.wheel(0, 500); p.wait_for_timeout(2500)
    # promise the first item
    btns = p.locator("[data-promise]")
    if btns.count():
        btns.first.click(); p.wait_for_timeout(2500)
    p.mouse.wheel(0, 600); p.wait_for_timeout(2500)
    p.mouse.wheel(0, -1200); p.wait_for_timeout(800)
    p.click("#proveBtn"); p.wait_for_timeout(3500)
    p.click("#sweaterBtn"); p.wait_for_timeout(3000)
    p.mouse.wheel(0, 700); p.wait_for_timeout(2500)
    p.click("#sweaterBtn"); p.wait_for_timeout(1500)
    ctx.close(); b.close()
print("recorded")
