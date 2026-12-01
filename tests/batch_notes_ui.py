"""Exercise sidebar selection, atomic batch edits and editable text in the desktop app."""
import base64
import hashlib
import io
import json
import os
import subprocess
import uuid
import zipfile

from PIL import Image
from playwright.sync_api import sync_playwright
from review_ui import exported_file, fixtures, launch, notes, stop, wait, work

profile = work / "profile"
profile.mkdir()
(profile / "updates.json").write_text('{"automatic":false}')
os.environ["FRAMENOTE_DATA_DIR"] = str(profile)
picture = work / "source.png"
Image.new("RGB", (800, 500), "#242424").save(picture)
voice = work / "voice.m4a"
subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=duration=0.5", str(voice)], check=True)
asset = hashlib.sha256(voice.read_bytes()).hexdigest()


def package(image):
    source = picture if image else fixtures / "vfr.mp4"
    entries = [dict(id=str(uuid.uuid4()), number=i+1, startUs=0 if image else i*300000,
                    endUs=None, text=f"Note {i+1}", opacity=50+i*10) for i in range(5)]
    entries[0]["shape"] = dict(kind="text", x=.1, y=.1, toX=.6, toY=.4)
    if not image:
        entries[2]["endUs"] = 1100000
        entries[4].update(endUs=1700000, voice=dict(asset=asset, durationUs=500000))
    doc = dict(id=str(uuid.uuid4()), version=2 if image else 1, fileName=source.name,
               durationUs=0 if image else 3000000, lastNoteNumber=5, notes=entries)
    path = work / (source.name + ".framenote")
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("review.json", json.dumps(doc))
        archive.write(source, "media/source"+source.suffix)
        if not image:
            archive.write(voice, "voice/"+asset+".m4a")
    return path


def fill(page, field, value):
    control = page.locator("#"+field)
    control.fill(str(value))
    control.press("Tab")


def check_batch(p, image):
    def click(number, *modifiers):
        p.locator(".note").filter(has=p.get_by_text(f"#{number}", exact=True)).locator(".stamp").click(modifiers=list(modifiers))

    def selection():
        return set(p.locator(".note.selected .noteNumber").all_inner_texts())

    def check_click_away():
        baseline=notes(p)
        click(1)
        p.locator("#noteFontSize").fill("27")
        click(2)
        assert selection()=={"#2"} and notes(p)[0]["shape"]["fontSize"]==27
        p.keyboard.press("Control+z")
        assert notes(p)==baseline
        click(1)
        p.locator("#noteOpacity").fill("41")
        p.locator("#stage").click(position={"x":4,"y":4})
        assert notes(p)[0]["opacity"]==41 and not selection()
        p.keyboard.press("Control+z")
        assert notes(p)==baseline
        click(1)
        click(3,"Control")
        p.locator("#noteOpacity").fill("29")
        click(2)
        assert selection()=={"#2"} and [n["opacity"] for n in notes(p)]==[29,60,29,80,90]
        p.keyboard.press("Control+z")
        assert notes(p)==baseline
        if image:return
        click(3)
        p.locator("#noteStart").fill("1.2")
        p.locator("#noteDuration").click()
        assert notes(p)[2]["startUs"]==1200000 and notes(p)[2]["endUs"]==1700000
        p.locator("#noteDuration").fill("0.75")
        p.locator("#editorHeading").click()
        assert notes(p)[2]["endUs"]==1950000
        p.locator("#noteDuration").fill("0.45")
        click(2,"Control")
        assert selection()=={"#2","#3"} and notes(p)[2]["endUs"]==1650000
        click(3)
        p.locator("#noteStart").fill("9")
        click(1)
        assert selection()=={"#1"} and notes(p)[2]["startUs"]==1200000
        p.keyboard.press("Control+z")
        p.keyboard.press("Control+z")
        p.keyboard.press("Control+z")
        assert notes(p)==baseline

    check_click_away()
    original = notes(p)
    click(1)
    click(3, "Control")
    assert selection()=={"#1","#3"} and p.locator("#editorHeading").inner_text()=="批量编辑（2 条）"
    assert p.locator("#noteOpacity").get_attribute("placeholder")=="多个值"
    assert p.locator("#body").is_hidden() and p.locator("#noteFontSize").is_hidden()
    assert not p.locator('#colors [aria-pressed="true"]').count()
    assert p.locator("#noteTiming").is_hidden()==image
    if not image:p.locator("#reviewPanel").screenshot(path=str(work/"batch-details.png"))
    p.locator('#colors [data-color]').last.click()
    color = p.locator('#colors [data-color]').last.get_attribute('data-color')
    after = notes(p)
    for i,n in enumerate(after):
        assert n==({**original[i],"color":color} if i in (0,2) else original[i])
    p.keyboard.press("Control+z")
    assert notes(p)==original and selection()=={"#1","#3"}
    p.keyboard.press("Control+Shift+z")
    assert notes(p)==after
    p.locator("#noteOpacity").fill("35")
    p.keyboard.press("Enter")
    assert [n["opacity"] for n in notes(p)]==[35,60,35,80,90]
    click(3,"Control")
    assert selection()=={"#1"} and p.locator("#noteFontSize").is_visible()
    click(2)
    click(4,"Shift")
    assert selection()=={"#2","#3","#4"}
    click(3,"Shift")
    assert selection()=={"#2","#3"}
    if not image:
        assert p.locator("#noteStart").input_value()==p.locator("#noteDuration").input_value()==""
        before=notes(p)
        fill(p,"noteStart",2.9)
        assert notes(p)==before
        fill(p,"noteStart",1.4)
        a,b=notes(p)[1:3]
        assert a["startUs"]==b["startUs"]==1400000 and a["endUs"] is None and b["endUs"]==1900000
        fill(p,"noteDuration",.4)
        assert all(n["endUs"]==1800000 for n in notes(p)[1:3])
        fill(p,"noteDuration",0)
        assert all(n["endUs"] is None for n in notes(p)[1:3])
        p.locator("#linkTracks").click()
        click(5)
        click(3,"Control")
        assert p.locator("#noteDuration").is_disabled()
        fill(p,"noteStart",.2)
        assert p.evaluate("doc.timeline.clips.find(c=>c.track==='voice').startUs")==200000
    click(1)
    assert selection()=={"#1"} and p.locator("#body").is_visible()


def check_text(proc,p,image):
    before_creation=notes(p)
    p.locator("#text").click()
    overlay=p.locator("#overlay").bounding_box()
    p.mouse.click(overlay["x"]+.45*overlay["width"],overlay["y"]+.50*overlay["height"])
    assert p.locator("#canvasText").evaluate("el=>el===document.activeElement")
    p.keyboard.press("Control+Enter");p.keyboard.press("Control+z")
    assert notes(p)==before_creation
    p.locator("#text").click()
    rect=p.locator("#overlay").bounding_box()
    def spot(x,y):
        return rect["x"]+x*rect["width"],rect["y"]+y*rect["height"]
    p.mouse.move(*spot(.18,.45));p.mouse.down();p.mouse.move(*spot(.72,.88),steps=4);p.mouse.up()
    assert p.locator("#canvasText").evaluate("el=>el===document.activeElement")
    p.keyboard.insert_text("MMMM")
    p.keyboard.press("Control+Enter")
    n=notes(p)[-1]
    assert n["text"]=="MMMM"
    text=p.locator(f'#ink [data-note="{n["id"]}"] [data-shape] text')
    assert text.get_attribute("font-size")=="16"

    def glyph_bounds():
        if image:
            source="data:image/png;base64,"+base64.b64encode(picture.read_bytes()).decode()+"#"
            encoded=p.evaluate("""async base=>{const size=await imageExport.prepare(base,doc.notes);
              try{return await imageExport.chunk(0,size)}finally{imageExport.release()}}""",source)
            frame=base64.b64decode(encoded)
            w,h=picture_size
        else:
            p.locator("#exportVideo").click()
            video=exported_file(proc)
            frame=subprocess.check_output(["ffmpeg","-v","error","-ss",str(n["startUs"]/1e6+.08),"-i",str(video),
                                           "-frames:v","1","-c:v","png","-f","image2pipe","-"])
            w,h=p.evaluate("[v.videoWidth,v.videoHeight]")
        with Image.open(io.BytesIO(frame)) as png:
            s=n["shape"]
            crop=png.crop((round(w*s["x"])+5,round(h*s["y"])+3,
                           round(w*s["toX"])-4,round(h*s["toY"])-4))
            return crop.convert("L").point(lambda v:255 if v>105 else 0).getbbox()

    if image:
        with Image.open(picture) as im:picture_size=im.size
    before=glyph_bounds()
    fill(p,"noteFontSize",32)
    assert notes(p)[-1]["shape"]["fontSize"]==32 and text.get_attribute("font-size")=="32"
    after=glyph_bounds()
    assert after[2]-after[0] > 1.8*(before[2]-before[0]),(before,after)
    box=p.locator(f'#ink [data-note="{n["id"]}"] rect.inkHit')
    box.dblclick()
    assert p.locator("#canvasText").evaluate("el=>el===document.activeElement && getComputedStyle(el).fontSize==='32px'")
    p.keyboard.press("Control+Enter")


with sync_playwright() as pw:
    for image in [False,True]:
        ready="typeof imageDoc==='function' && imageDoc() && !busy" if image else "typeof ready!=='undefined' && ready && !busy"
        proc,p=launch(pw,package(image),ready)
        try:
            if not image:p.evaluate("transport.pause()")
            check_batch(p,image)
            check_text(proc,p,image)
            expected=notes(p)
            p.keyboard.press("Control+s")
            saved=exported_file(proc)
        finally:stop(proc)
        proc,p=launch(pw,saved,ready)
        try:assert notes(p)==expected
        finally:stop(proc)
print("PASS: Ctrl/Shift selection, mixed fields, atomic timing, linked voice, undo, inline typing, font size, PNG and package reopen.",work)
