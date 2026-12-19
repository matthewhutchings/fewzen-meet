"""Fit a shared facial surface to five local portraits. Keep measurements private."""
import json
from pathlib import Path
import mediapipe as mp
import numpy as np

root = Path(__file__).resolve().parents[2]
out = root / ".fewzen-avatar/three-test"
out.mkdir(mode=0o700, parents=True, exist_ok=True)
files={i: next((root / "morematthew").glob(f"*-{i}.png")) for i in range(1,6)}
vision = mp.tasks.vision
config = vision.FaceLandmarkerOptions(
    base_options=mp.tasks.BaseOptions(model_asset_path=str(root / ".fewzen-avatar/lab/face.task"))
)
views=[None]  # Match the numeric filename suffixes.
with vision.FaceLandmarker.create_from_options(config) as detector:
    for filename in files.values():
        image=mp.Image.create_from_file(str(filename))
        result = detector.detect(image)
        points = np.array([[p.x*image.width-312, p.y*image.height-180, -p.z*image.width]
                        for p in result.face_landmarks[0][:468]])
        points[:,2] -= np.mean(points[[234,454],2])
        views.append(points)
    # Use the generated macro only as a texture camera. It must never
    # participate in fitting geometry or speech targets.
    macro = None
    source = root / "morematthew/face-macro.png"
    if source.is_file():
        image = mp.Image.create_from_file(str(source))
        result = detector.detect(image)
        if result.face_landmarks:
            macro = [[round(p.x * image.width, 3), round(p.y * image.height, 3)]
                     for p in result.face_landmarks[0][:468]]
edges = vision.FaceLandmarksConnections.FACE_LANDMARKS_TESSELATION
faces = [[edges[i+j].start for j in range(3)] for i in range(0,len(edges),3)]
oval = [e.start for e in vision.FaceLandmarksConnections.FACE_LANDMARKS_FACE_OVAL]

# Estimate each side camera's projection using stable bridge, eye and cheek landmarks.
# Solve for depth from both horizontal disparities with a landmark prior to handle
# small changes of expression and perspective across the portraits.
front = views[4].copy()
front[:,2] *= .82
front[:,2] -= 23*np.clip((372-front[:,1])/137,0,1)
basis = np.column_stack([front,np.ones(len(front))])
denom = 1.05
depth = front[:,2] * denom
for view in (views[1],views[5]):
    mask = (front[:,1] < 540) & (front[:,2] > 60)
    projection = np.linalg.lstsq(basis[mask],view[mask,0],rcond=None)[0]
    disparity = view[:,0] - basis[:,[0,1,3]] @ projection[[0,1,3]]
    depth += disparity*projection[2]
    denom += projection[2]**2
    print("side camera",projection.round(3))
front[:,2] += np.clip(depth/denom-front[:,2],-18,18)
# Register expression references to the neutral portrait on the non-moving mid face.
def register(view):
    anchors=[33,133,362,263,168,6,197,4,1,98,327]
    a=view[anchors,:2]; b=front[anchors,:2]
    u,s,vt=np.linalg.svd((a-a.mean(0)).T@(b-b.mean(0)))
    rot=u@vt
    scale=s.sum()/((a-a.mean(0))**2).sum()
    return (view[:,:2]-a.mean(0))@rot*scale+b.mean(0)
smile=np.clip(register(views[3])-front[:,:2],-18,18)
speaking=np.clip(register(views[2])-front[:,:2],-60,60)
# Follow the measured crown silhouette, keeping front UVs within the hair.
img=mp.Image.create_from_file(str(files[4])).numpy_view()[180:,312:,:3].astype(float)
outline=np.array([[260,46,-20],[328,26,-17],[404,64,-22],[463,100,-31],[482,165,-37],[465,243,-37],[450,328,-29],[446,393,-18],[438,431,-19],[432,471,-20],[422,512,-20],[410,558,-15],[393,596,6],[375,625,32],[351,651,51],[329,670,70],[305,686,78],[277,697,94],[242,702,98],[207,695,92],[181,682,81],[158,664,66],[139,644,48],[118,616,29],[102,587,7],[89,549,-19],[81,499,-22],[76,457,-21],[72,417,-19],[66,379,-15],[57,321,-27],[52,260,-31],[40,202,-28],[49,142,-22],[113,87,-29],[184,36,-21]],float)
rim=[]
for k in range(36*12):
    i=k//12; u=(k%12)/12
    p=outline[i]*(1-u)+outline[(i+1)%36]*u
    if i<6 or i>=30:
        axis=p[:2]-[260,326]
        samples=np.linspace(.78,1.18,160)
        x,y=np.rint(samples[:,None]*axis+[260,326]).astype(int).T
        r,g,b=img[np.clip(y,0,380),np.clip(x,0,504)].T
        ok=(r-b>29)&(y>7)&(x>10)&(x<500)
        inds=np.where(np.convolve(ok.astype(float),np.ones(5),'same')>=4)[0]
        if len(inds):
            t=samples[inds[-1]]
            p[:2]+=(t-1)*axis*min(1,(6-k/12 if i<6 else k/12-30)*1.4)
    rim.append(p)
def packed(a):
    return np.array(a).round(3).tolist()
(out/'mesh.json').write_text(json.dumps(dict(macro=macro,points=packed(front),faces=faces,oval=oval,
    sides=[packed(views[5][oval,:2]),packed(views[1][oval,:2])],
    smile=packed(smile),speaking=packed(speaking),mouth=packed(views[2][:,:2]),rim=packed(rim))))
