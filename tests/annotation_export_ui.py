"""Verify same-frame drawings through a package round trip and decoded MP4 frames."""
import json
import os
import re
import subprocess
import time

from playwright.sync_api import sync_playwright
from pywinauto import Desktop
from review_ui import exported_file, at, launch, notes, stop, wait, work

profile = work / 'profile'
profile.mkdir()
(profile / 'updates.json').write_text('{"automatic":false}')
os.environ['FRAMENOTE_DATA_DIR'] = str(profile)
source, package, output = (work / name for name in ('source.mp4', 'drawings.framenote', 'annotated.mp4'))
subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i',
                'testsrc2=size=1280x720:rate=30000/1001:duration=5,hue=s=0',
                '-c:v', 'libx264', '-crf', '12', '-pix_fmt', 'yuv420p', str(source)], check=True)


def save(page, proc, button, path):
    page.locator('#' + button).click()
    exported_file(proc,path,timeout=180)


with sync_playwright() as pw:
    proc, p = launch(pw, source)
    try:
        at(p, 30)
        for tool, y in [('line', .2), ('box', .5), ('arrow', .8)]:
            p.locator('#' + tool).click()
            bounds = p.locator('#overlay').bounding_box()
            def point(x, y):
                return bounds['x'] + x*bounds['width'], bounds['y'] + y*bounds['height']
            p.mouse.move(*point(.2, y))
            p.mouse.down()
            p.mouse.move(*point(.7, y + (.15 if tool == 'box' else 0)))
            p.mouse.up()
            if tool=='line':p.locator('#body').fill('Same-frame Mark')
        assert [n['shape']['kind'] for n in notes(p)] == ['line', 'box', 'arrow']
        assert p.locator('#ink .inkBadge').count() == 3
        arrow_head = p.locator('#ink [data-shape] path[transform]')
        assert arrow_head.evaluate("el=>[el.getBBox().width,el.getBBox().height]")==[19.5,18]
        # Compare the magnified endpoint against the triangle alone, including antialiasing.
        p.evaluate("""async()=>{
          const w=120,h=100,scale=8,x=90,y=35;
          async function pixels(layer){
            const img=new Image();
            img.src='data:image/svg+xml,'+encodeURIComponent(new XMLSerializer().serializeToString(layer));
            await img.decode();
            const canvas=document.createElement('canvas');canvas.width=w*scale;canvas.height=h*scale;
            const ctx=canvas.getContext('2d');ctx.drawImage(img,0,0);
            return ctx.getImageData(x*scale-16,y*scale-16,32,32).data;
          }
          for(const extra of [{},{thirdX:.52,thirdY:.22},{points:[{x:.1,y:.8},{x:.52,y:.66},{x:.75,y:.35}]}]){
            const layer=svg('svg',{width:w*scale,height:h*scale,viewBox:'0 0 '+w+' '+h});
            drawShape(layer,{id:'tip',color:'#18bf37',shape:{kind:'arrow',x:.1,y:.8,toX:.75,toY:.35,...extra}},w,h);
            layer.querySelector('.inkHit').remove();
            const withShaft=await pixels(layer);
            layer.querySelector('.inkShape').remove();
            const head=await pixels(layer);
            if(!head.some(a=>a)||!withShaft.every((v,i)=>v===head[i]))throw Error('Shaft visible at the arrow tip');
          }
        }""")
        p.keyboard.press('Control+z')
        assert [n['shape']['kind'] for n in notes(p)] == ['line', 'box']
        p.keyboard.press('Control+Shift+z')
        assert len(notes(p)) == 3
        at(p, 90)
        p.locator('#stage').press('i')
        at(p, 106)
        p.keyboard.press('o')
        p.locator('#body').fill('Region')
        p.keyboard.press('Escape')
        at(p, 142)
        p.locator('#point').click()
        p.locator('#body').fill('Tail Mark')
        p.keyboard.press('Escape')
        expected = notes(p)
        save(p, proc, 'save', package)
    finally:
        stop(proc)
    proc, p = launch(pw, package)
    try:
        assert notes(p) == expected
        at(p, 30)
        assert p.locator('#ink .inkBadge').count() == 3
        save(p, proc, 'exportVideo', output)
    finally:
        stop(proc)

streams = json.loads(subprocess.check_output(['ffprobe', '-v', 'error', '-show_streams', '-of', 'json', str(output)]))['streams']
assert len(streams) == 1 and streams[0]['codec_name'] == 'h264'
assert int(streams[0]['nb_frames']) == 150 and streams[0]['width'] == 1280


def cropped_frames(crop, pixel_format, stride):
    raw = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', str(output), '-vf', 'crop=' + crop,
                                   '-f', 'rawvideo', '-pix_fmt', pixel_format, '-'])
    assert len(raw) == stride * 150
    return (raw[i:i+stride] for i in range(0, len(raw), stride))


# Sample the caption area above the persistent annotation progress strip.
footer_height = streams[0]['height'] - 720 - 18
footer = cropped_frames(f'iw:{footer_height}:0:720', 'gray', 1280 * footer_height)
for i, pixels in enumerate(footer):
    assert (max(pixels) > 180) == (30 <= i < 60 or 90 <= i < 106 or 142 <= i), ('footer', i)
# The source is monochrome. Sample the colored stroke of each drawing on every frame.
arrow=expected[2]['shape']
tip_x,tip_y=round(1280*arrow['toX']),round(720*arrow['toY'])
# Sixteen pixels behind the tip, the wider head covers both sides beyond the shaft.
for dy in (-5,5):
    pixel=list(cropped_frames(f'2:2:{tip_x-17}:{tip_y+dy}', 'rgb24', 12))[40][:3]
    assert max(pixel)-min(pixel)>30,(dy,pixel)
for y in (.2, .5, .8):
    region = cropped_frames(f'24:16:600:{int(720*y)-8}', 'rgb24', 24 * 16 * 3)
    for i, pixels in enumerate(region):
        colored = any(max(pixel) - min(pixel) > 30 for pixel in zip(*[iter(pixels)] * 3))
        assert colored == (30 <= i < 60), ('drawing', y, i)

result = subprocess.run(['ffmpeg', '-i', str(source), '-i', str(output), '-filter_complex',
                         '[0:v]trim=end=0.9,setpts=PTS-STARTPTS[ref];[1:v]crop=1280:720:0:0,trim=end=0.9,setpts=PTS-STARTPTS[test];[ref][test]ssim',
                         '-f', 'null', '-'], capture_output=True, text=True, check=True)
ssim = float(re.search(r'All:([0-9.]+)', result.stderr).group(1))
ratio = output.stat().st_size / source.stat().st_size
assert ssim > .95 and ratio < 1, (ssim, ratio)
print(f'PASS: 150 decoded frames at 29.97 fps, three simultaneous drawings, undo/redo, package reopen, '
      f'1s Mark, Region, tail clipping and silent video; size {ratio:.1%}, SSIM {ssim:.6f}.', work)
