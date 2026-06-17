// Test square-normalization: does flattening both catalog + query to a SQUARE let portrait AND
// landscape (Location) cards match via ORB? Compares portrait-norm vs square-norm on tight crops.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
const LEGACY = process.env.LEGACY_ROOT || '/Users/brevin/Developer/Inkwell Keeper/Inkwell Keeper';
const manifest = JSON.parse(readFileSync('packages/card-data/src/generated/manifest.json','utf8')).images;
const localUrl=(id)=>{const m=manifest[id];return m?.hasLocal?`data:image/${m.localExt==='jpg'?'jpeg':m.localExt};base64,${readFileSync(join(LEGACY,'Resources/CardImages',m.localDir,m.localFile)).toString('base64')}`:null;};
const CANDS={Sunglasses:localUrl('Azurite_Sea_202_Sunglasses'),HotPotato:localUrl('Azurite_Sea_195_Hot_Potato'),Galactic:localUrl('Azurite_Sea_204_Galactic_Council_Chamber___Courtroom'),d_Ariel:localUrl('The_First_Chapter_1_Ariel___On_Human_Legs'),d_Bounce:localUrl('Rise_of_the_Floodborn_97_Bounce')};
const BOXES={Galactic:[505,485,130,95],Sunglasses:[650,440,125,140],HotPotato:[795,430,120,130]};
const browser=await chromium.launch();const page=await browser.newPage();
page.on('pageerror',(e)=>console.log('[pageerror]',e.message));
await page.goto('http://localhost:5174/');
const out=await page.evaluate(async({cands,boxes})=>{
  const cvUrl=(await import('/@fs/Users/brevin/Developer/LorcanaTable/node_modules/@techstark/opencv-js/dist/opencv.js?url')).default;
  if(!window.cv||!window.cv.Mat){await new Promise((res,rej)=>{const s=document.createElement('script');s.src=cvUrl;s.onload=res;s.onerror=rej;document.head.appendChild(s);});await new Promise((r)=>{if(window.cv.Mat)return r();window.cv.onRuntimeInitialized=r;});}
  const cv=window.cv;const load=(u)=>new Promise((res,j)=>{const im=new Image();im.onload=()=>res(im);im.onerror=j;im.src=u;});
  const orb=new cv.ORB(500);const bf=new cv.BFMatcher(cv.NORM_HAMMING,false);
  const describe=(g)=>{const kp=new cv.KeyPointVector();const des=new cv.Mat();orb.detectAndCompute(g,new cv.Mat(),kp,des);kp.delete();return des;};
  async function desFromUrl(url,W,H){const im=await load(url);const c=document.createElement('canvas');c.width=W;c.height=H;c.getContext('2d').drawImage(im,0,0,W,H);const m=cv.imread(c);const g=new cv.Mat();cv.cvtColor(m,g,cv.COLOR_RGBA2GRAY);const d=describe(g);m.delete();g.delete();return d;}
  function counts(qdes,cand){const r={};for(const[n,t]of Object.entries(cand)){const mm=new cv.DMatchVectorVector();let good=0;bf.knnMatch(qdes,t,mm,2);for(let i=0;i<mm.size();i++){const p=mm.get(i);if(p.size()>=2&&p.get(0).distance<0.75*p.get(1).distance)good++;p.delete();}mm.delete();r[n]=good;}return r;}
  const frame=await load('/_angled.png');
  const SQ=420;
  // build square candidate descriptors
  const candSq={};for(const[n,u]of Object.entries(cands)){if(u)candSq[n]=await desFromUrl(u,SQ,SQ);}
  const res={};
  for(const[name,box]of Object.entries(boxes)){
    const c=document.createElement('canvas');c.width=SQ;c.height=SQ;c.getContext('2d').drawImage(frame,box[0],box[1],box[2],box[3],0,0,SQ,SQ);
    const m=cv.imread(c);const g=new cv.Mat();cv.cvtColor(m,g,cv.COLOR_RGBA2GRAY);const qd=describe(g);
    res[name]=counts(qd,candSq);m.delete();g.delete();qd.delete();
  }
  return res;
},{cands:CANDS,boxes:BOXES});
for(const[n,r]of Object.entries(out))console.log('SQUARE',n,'->',JSON.stringify(r));
await browser.close();
