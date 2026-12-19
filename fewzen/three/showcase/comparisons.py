"""Build short, labelled comparisons directly from the full-resolution renders."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
from subprocess import run
import tempfile

root=Path(__file__).resolve().parents[3]
src=root/'.fewzen-avatar/three-test'
media=root/'.fewzen-avatar/showcase/media'
font=ImageFont.truetype('/System/Library/Fonts/Supplemental/Arial Bold.ttf',33)
def ff(*args):
    run(['ffmpeg','-nostdin','-v','error','-y',*map(str,args)],check=True)
def compare(key,paths,names,start,duration,crop,slow=1,audio=True):
    with tempfile.TemporaryDirectory() as tmp:
        overlay=Path(tmp)/'legend.png'
        im=Image.new('RGBA',(1600,900))
        pen=ImageDraw.Draw(im)
        pen.rectangle((798,0,801,899),fill='#102923')
        for i,text in enumerate(names):
            x=i*800+30
            w=font.getlength(text)+84
            pen.rounded_rectangle((x,798,x+w,870),radius=36,fill=(7,29,26,231))
            pen.ellipse((x+26,827,x+40,841),fill=('#faf8ea','#d3fc86')[i])
            pen.text((x+54,833),text,font=font,anchor='lm',fill='white')
        im.save(overlay)
        inputs=[]
        for path in paths:inputs.extend(['-ss',start,'-t',duration,'-i',src/path])
        filters=[]
        for j in range(2):
            filters.append(f'[{j}:v]setpts={slow}*(PTS-STARTPTS),fps=30,{crop},scale=800:900:flags=lanczos,setsar=1[v{j}]')
        filters.append('[v0][v1]hstack=shortest=1[split];[split][2:v]overlay=0:0:format=auto,format=yuv420p[out]')
        sound=['-map','0:a','-c:a','aac','-b:a','128k','-af',f'afade=t=in:d=0.05,afade=t=out:st={duration-.12}:d=0.12'] if audio else ['-an']
        dest=media/(key+'.mp4')
        ff(*inputs,'-i',overlay,'-filter_complex',';'.join(filters),'-map','[out]',*sound,'-c:v','libx264','-threads','6','-preset','fast','-crf','18','-movflags','+faststart',dest)
        ff('-ss',1.9,'-i',dest,'-frames:v',1,'-vf','scale=960:-2','-q:v',2,media/(key+'.jpg'))
        print(key,dest.stat().st_size,flush=True)
compare('tone',['acting/confidence/presenter.mp4','acting/amusement/presenter.mp4'],['Confident','Amused'],0,5.4,'crop=768:864:576:116',audio=True)
compare('eyeline',['camera/locked/film.mp4','camera/following/film.mp4'],['Fixed gaze','Following the lens'],5.9,5.25,'crop=896:1008:512:40')
compare('diction',['mouth-v2/old/film.mp4','mouth-v2/new/film.mp4'],['Original','Revised rig'],.22,5.7,'crop=480:540:720:380',slow=2,audio=False)
# Use the corresponding graphic transitions in each localised film.
with tempfile.TemporaryDirectory() as tmp:
    pieces=[]
    for code,at,label in [('en-GB',23.7,'English'),('es-ES',28.2,'Español')]:
        overlay=Path(tmp)/(code+'.png')
        im=Image.new('RGBA',(1600,900))
        pen=ImageDraw.Draw(im)
        pen.rounded_rectangle((1330,35,1560,109),radius=37,fill='#d3fc86')
        pen.text((1445,72),label,font=font,anchor='mm',fill='#0b211e')
        im.save(overlay)
        out=Path(tmp)/(code+'.mp4')
        ff('-ss',at,'-t',5.1,'-i',root/'outputs'/('Fewzen-'+code+'.mp4'),'-i',overlay,'-filter_complex','[0:v]scale=1600:900,fps=30,setsar=1[v];[v][1:v]overlay=0:0,format=yuv420p','-an','-c:v','libx264','-threads',5,'-crf',17,out)
        pieces.append(out)
    ff('-i',pieces[0],'-i',pieces[1],'-filter_complex','[0:v][1:v]concat=n=2:v=1:a=0','-an','-c:v','libx264','-threads',6,'-crf',17,'-movflags','+faststart',media/'diagram.mp4')
    ff('-ss',2,'-i',media/'diagram.mp4','-frames:v',1,'-vf','scale=960:-2','-q:v',2,media/'diagram.jpg')
