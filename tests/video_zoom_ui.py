"""Exercise cursor-anchored zoom against decoded pixels in the review UI and native Player."""
import ctypes, io, os, subprocess, time
from PIL import Image, ImageChops, ImageGrab
from playwright.sync_api import sync_playwright
from pywinauto import Desktop, keyboard, mouse
import win32gui, win32process
from review_ui import app, launch, stop, wait, work

profile=work/"profile";profile.mkdir()
(profile/"updates.json").write_text('{"automatic":false}')
os.environ["FRAMENOTE_DATA_DIR"]=str(profile)
clip=work/"zoom.mp4"
subprocess.run(["ffmpeg","-v","error","-f","lavfi","-i","color=c=black:s=640x360:r=12",
                "-t","30","-vf","drawbox=x=174:y=98:w=36:h=26:color=magenta:t=fill",
                "-c:v","libx264","-preset","ultrafast",str(clip)],check=True)

def marker(image):
    red,green,blue=image.convert("RGB").split()
    mask=ImageChops.subtract(ImageChops.darker(red,blue),green).point(lambda p:255 if p>155 else 0)
    return mask.getbbox()

def size(r):return (r[2]-r[0],r[3]-r[1])
def match(actual,expected,tolerance=2):
    return actual and max(abs(a-b) for a,b in zip(actual,expected))<=tolerance
def twice(r,x,y):
    return (2*r[0]-x,2*r[1]-y,2*r[2]-x,2*r[3]-y)
def eventually(read,accept):
    until=time.monotonic()+8
    while True:
        value=read()
        if accept(value):return value
        assert time.monotonic()<until,value
        time.sleep(.08)

def choose_file(proc,path):
    # Windows can host the common picker in a separate process owned by the player window.
    def owned_dialog():
        handles=[]
        def inspect(hwnd,_):
            owner=win32gui.GetWindow(hwnd,4)
            if (owner and win32gui.IsWindowVisible(hwnd) and win32gui.GetClassName(hwnd) in ("#32770","Window Class")
                    and win32process.GetWindowThreadProcessId(owner)[1]==proc.pid):
                handles.append(hwnd)
        win32gui.EnumWindows(inspect,None)
        return next(iter(handles),None)
    dialog=Desktop(backend="win32").window(handle=eventually(owned_dialog,bool))
    dialog.set_focus()
    filename=dialog.child_window(class_name="Edit",found_index=0)
    if filename.exists(timeout=.2):
        filename.set_edit_text(str(path));filename.type_keys("{ENTER}")
    else:
        dialog.type_keys("%n");dialog.type_keys("^a")
        dialog.type_keys(str(path),with_spaces=True);dialog.type_keys("{ENTER}")

with sync_playwright() as pw:
    proc,page=launch(pw,clip)
    try:
        page.set_viewport_size({"width":1440,"height":900})
        page.evaluate("document.fonts.ready")
        wait(page,"!busy && !document.querySelector('dialog[open]')")
        stage=page.locator("#stage")
        reset=page.get_by_role("button",name="还原屏幕")
        assert reset.is_hidden()
        snap=lambda: marker(Image.open(io.BytesIO(stage.screenshot(scale="css"))))
        before=eventually(snap,bool)
        base=page.locator("#overlay").bounding_box()
        clock=page.locator("#transport").bounding_box()
        region=stage.bounding_box()
        x,y=before[0]+3,before[1]+5
        def wheel(delta,ctrl=True):
            page.mouse.move(region["x"]+x,region["y"]+y)
            if ctrl:page.keyboard.down("Control")
            try:page.mouse.wheel(0,delta)
            finally:
                if ctrl:page.keyboard.up("Control")
        wheel(-480,False);eventually(snap,lambda r:match(r,before))
        wheel(-480);target=twice(before,x,y)
        eventually(snap,lambda r:match(r,target))
        def check_reset_position():
            view=stage.bounding_box();button=reset.bounding_box()
            assert abs(button["x"]+button["width"]/2-view["x"]-view["width"]/2)<1
            assert abs(view["y"]+view["height"]-button["y"]-button["height"]-12)<1
        check_reset_position()
        reset.click()
        eventually(snap,lambda r:match(r,before))
        assert reset.is_hidden() and page.locator("#overlay").bounding_box()==base
        wheel(-480);eventually(snap,lambda r:match(r,target))
        zoomed=page.locator("#overlay").bounding_box()
        assert abs(zoomed["width"]/base["width"]-2)<.001
        assert clock==page.locator("#transport").bounding_box()
        # Draw across the colored target while zoomed and check the saved source-relative coordinates.
        page.locator("#line").click()
        for index,(px,py) in enumerate([(target[0],target[1]),(target[2],target[3])]):
            page.mouse.move(region["x"]+px,region["y"]+py)
            if index==0:page.mouse.down()
        page.mouse.up()
        wait(page,"editing?.shape?.kind==='line'")
        coords=page.evaluate("[editing.shape.x,editing.shape.y,editing.shape.toX,editing.shape.toY]")
        assert match(coords,[174/640,98/360,210/640,124/360],.012),coords
        page.keyboard.press("Control+Enter")
        wheel(480)
        eventually(lambda:page.locator("#overlay").bounding_box(),lambda r:abs(r["width"]-base["width"])<.1)
        assert reset.is_hidden()
        wheel(480)
        eventually(lambda:page.locator("#overlay").bounding_box(),lambda r:abs(r["width"]-base["width"]/2)<.1)
        page.locator("#saveFrame").click()
        dest=work/"frame.png"
        choose_file(proc,dest)
        def read_export():
            try:
                with Image.open(dest) as frame:
                    return frame.copy()
            except OSError:
                return None
        with eventually(read_export, bool) as frame:
            assert frame.width==640 and frame.height>=360
            assert match(marker(frame.crop((0,0,640,360))),(174,98,210,124))
        page.locator("#fullPreview").click()
        wait(page,"isFullPreview()")
        check_reset_position()
        reset.click()
        assert reset.is_hidden()
        page.locator("#fullPreview").click()
        wait(page,"!isFullPreview()")
        wheel(480);reset.wait_for()
        other=work/"next.mp4";other.write_bytes(clip.read_bytes())
        page.evaluate("()=>{const el=document.createElement('input');el.type='file';el.id='dropSource';document.body.append(el)}")
        cdp=page.context.new_cdp_session(page)
        root=cdp.send("DOM.getDocument")["root"]["nodeId"]
        node=cdp.send("DOM.querySelector",{"nodeId":root,"selector":"#dropSource"})["nodeId"]
        cdp.send("DOM.setFileInputFiles",{"nodeId":node,"files":[str(other.resolve())]})
        cdp.detach()
        page.locator("#dropSource").evaluate("""el=>{
          const dataTransfer=new DataTransfer();dataTransfer.items.add(el.files[0]);
          document.querySelector('#stage').dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer}));el.remove();
        }""")
        wait(page,"name=>!busy && ready && doc.fileName===name",other.name)
        assert reset.is_hidden() and abs(page.locator("#overlay").bounding_box()["width"]-base["width"])<.1
        print("PASS review zoom in/out, cursor anchor, annotations, original-frame export and file reset",flush=True)
    finally:stop(proc)

proc=subprocess.Popen([str(app.with_name("FrameNote Player.exe")),str(clip),str(other)])
try:
    native=Desktop(backend="win32").window(process=proc.pid,title_re="FrameNote Player - .*")
    native.wait("ready",timeout=15);native.set_focus()
    window=Desktop(backend="uia").window(handle=native.handle)
    playlist=window.child_window(auto_id="PlaylistButton")
    playlist.wait("ready",timeout=10)
    eventually(playlist.get_toggle_state,bool)
    playlist.toggle()
    window.child_window(auto_id="Items").wait_not("visible",timeout=5)
    def surface():
        children=[]
        win32gui.EnumChildWindows(native.handle,lambda h,_:children.append(h),None)
        return next((win32gui.GetParent(h) for h in children if win32gui.GetClassName(h)=="FrameNote.VideoSurface"
                     and win32gui.GetClassName(win32gui.GetParent(h))=="FrameNote.VideoSurface"),None)
    area=win32gui.GetWindowRect(eventually(surface,bool))
    screen=lambda:marker(ImageGrab.grab(bbox=area,all_screens=True))
    before=eventually(screen,bool)
    x,y=before[0]+6,before[1]+5
    def scroll(count,ctrl=True):
        if ctrl:keyboard.send_keys("{VK_CONTROL down}")
        try:mouse.scroll(coords=(area[0]+x,area[1]+y),wheel_dist=count)
        finally:
            if ctrl:keyboard.send_keys("{VK_CONTROL up}")
    scroll(4,False);assert match(screen(),before)
    scroll(4);target=twice(before,x,y)
    eventually(screen,lambda r:match(r,target))
    # Click the on-video control through the native VLC surface at the actual display DPI.
    dpi=ctypes.windll.user32.GetDpiForWindow(native.handle)/96
    def click_reset():
        mouse.click(coords=((area[0]+area[2])//2,area[3]-round(26*dpi)))
        eventually(screen,lambda r:match(r,before))
    click_reset()
    scroll(4);eventually(screen,lambda r:match(r,target))
    window.child_window(auto_id="Next").invoke()
    window.child_window(auto_id="Still").wait("visible",timeout=10)
    eventually(screen,lambda r:match(r,target))
    click_reset()
    scroll(-4);eventually(screen,lambda r:r and match(size(r),[n/2 for n in size(before)]))
    window.child_window(auto_id="Toggle").invoke()
    eventually(screen,lambda r:r and match(size(r),[n/2 for n in size(before)]))
    if not playlist.get_toggle_state():playlist.toggle()
    window.child_window(title=other.name,control_type="Text").click_input()
    eventually(native.window_text,lambda title:other.name in title)
    if playlist.get_toggle_state():playlist.toggle()
    eventually(screen,lambda r:match(r,before))
    print("PASS native playback, stepped still, cursor anchor, zoom out, resume and file reset",flush=True)
finally:
    if proc.poll() is None:proc.terminate();proc.wait()
