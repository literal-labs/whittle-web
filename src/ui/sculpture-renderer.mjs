// A carved billet and a continuous shaving, rasterised in a small fixed palette.
// Faces carry their own grain coordinates so the print turns with the sculpture.
const paper=[247,246,239];
const inks=[[53,48,39],[96,69,48],[159,85,47],[206,100,49],[236,137,72],[235,174,108],[229,197,149],paper];
const steel=[[55,62,62],[80,91,91],[104,118,115],[135,148,142],[162,174,165],[189,199,188],[218,222,208],paper];
const bayer=[0,8,2,10,12,4,14,6,3,11,1,9,15,7,13,5];
const letters={
  W:[5,5,5,7,5],H:[5,5,7,5,5],I:[7,2,2,2,7],T:[7,2,2,2,2],L:[4,4,4,4,7],E:[7,4,6,4,7],
  '0':[7,5,5,5,7],'1':[2,6,2,2,7],'+':[0,2,7,2,0],'-':[0,0,7,0,0],'/':[1,1,2,4,4],'>':[4,2,1,2,4],
};
// A 16-row × 16-column patch from blk.0.ffn_gate.pn in the Whittle 9B release,
// folded into [depth][height][length]. Every face samples the same 256 weights.
const matrixRows=["+0-++00--0-0++0+", "0+--+0--+0-00+0+", "00-0-0+-0++0---0", "-00-000+0+0+0-0-", "-+000+0-0+--++--", "+-0+0--00++0-0-+", "-++++000++----00", "++000--0--+00++-", "--0++-0+0-0+-+++", "--0-0+0-+0-0-000", "+0+0+00-0+000+0+", "-+000-+++--000-+", "00-+0000--000+-0", "++00+++-00-++000", "0-00+-++0++---+-", "0-----00+00-0000"];
const tau=Math.PI*2;
const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const sub=(a,b)=>a.map((v,i)=>v-b[i]);
function xy(p,yaw,tilt,bank){
  const x=p[0]*Math.cos(yaw)+p[2]*Math.sin(yaw),z=p[2]*Math.cos(yaw)-p[0]*Math.sin(yaw);
  const y=p[1]*Math.cos(tilt)-z*Math.sin(tilt);
  const depth=p[1]*Math.sin(tilt)+z*Math.cos(tilt);
  return [x*Math.cos(bank)-y*Math.sin(bank),x*Math.sin(bank)+y*Math.cos(bank),depth];
}
function glyph(code,x,y){
  const rows=letters[code];return rows&&x>=0&&x<3&&y>=0&&y<5&&(rows[y]&(4>>x));
}
export function createRenderer(canvas,state){
  const ctx=canvas.getContext('2d',{alpha:true,willReadFrequently:true});
  let {compact,visible,still,stage,progress,aimX,aimY}=state;
  let time=0,last=0,frame=0,timer=false;
  let px=0,py=0,energy=0,peel=0,printed='WHITTLE',serial=0;
  let edgeX=0,edgeY=0,carving=1,engage=0,twirl=0,twirlWeight=0,writingWeight=0,loadingWeight=0;
  const chips=[];
  let w,h,img,depth;
  function resize(){
    w=compact?64:288;h=compact?52:202;
    canvas.width=w;canvas.height=h;img=ctx.createImageData(w,h);depth=new Float32Array(w*h);
  }
  function carvingTarget(){
    if(stage==='idle')return 1;
    if(stage==='download')return progress<.58?1:clamp((.97-progress)/.39,0,1);
    if(stage==='loading')return .14;
    return stage==='tool'?.18:0;
  }
  function change(next,value=0){
    progress=clamp(value||0,0,1);
    if(next===stage && still && compact)return;
    if(next!==stage){
      stage=next;energy=.7;
      if(next==='ready')burst(8);
      if(next==='loading'&&visible&&!still)wake();
    }
    if(still){carving=carvingTarget();twirlWeight=stage==='thinking'?1:0;twirl=0;writingWeight=stage==='writing'?1:0;draw();}
  }
  function burst(n=5,keyEvent=false){
    if(still)return;
    energy=1;
    const mark='WHITTLE01+-/'[serial%12];
    if(keyEvent)printed=(printed+mark).slice(-12);
    for(let i=0;i<n;i++){
      const k=++serial,seed=Math.sin(k*78.233)*4398.543,rand=seed-Math.floor(seed);
      chips.push({age:0,x:edgeX-.12-rand*.2,y:edgeY-.10,z:.36,dx:-.35-rand*.70,dy:-.28-rand*.65,
        spin:k*1.65,letter:(keyEvent?mark:'01+->/'[k%6]),size:.7+rand});
    }
    while(chips.length>27)chips.shift();
  }
  function draw(){
    img.data.fill(0);depth.fill(-Infinity);
    const scale=compact?16.3:70, cx=w*.50,cy=h*.56;
    const yaw=-(.49+.15*carving)+Math.sin(time*.29)*.10+px*.23,tilt=-.47+Math.sin(time*.21)*.07+py*.16;
    const toScreen=p=>{
      const [x,y,z]=xy(p,yaw*(1-twirlWeight),tilt*(1-twirlWeight),-.27*(1-twirlWeight)),persp=5.8/(5.8-z*.26);
      return [cx+x*scale*persp,cy+y*scale*persp,z];
    };
    function put(ix,iy,z,ink,palette=inks){
      if(ix<0||iy<0||ix>=w||iy>=h)return;
      const at=iy*w+ix;if(z<depth[at])return;depth[at]=z;
      const rgb=palette[ink];const k=at*4;
      img.data[k]=rgb[0];img.data[k+1]=rgb[1];img.data[k+2]=rgb[2];img.data[k+3]=255;
    }
    let coverage=1;
    function face(points,uvs,tone,grain=true,palette=inks){
      const p=points.map(toScreen);
      const n=cross(sub(p[1],p[0]),sub(p[2],p[0]));
      if(Math.abs(n[2])<.05)return;
      const loX=Math.max(0,Math.floor(Math.min(...p.map(v=>v[0])))),hiX=Math.min(w-1,Math.ceil(Math.max(...p.map(v=>v[0]))));
      const loY=Math.max(0,Math.floor(Math.min(...p.map(v=>v[1])))),hiY=Math.min(h-1,Math.ceil(Math.max(...p.map(v=>v[1]))));
      const [a,b,c]=p,det=(b[1]-c[1])*(a[0]-c[0])+(c[0]-b[0])*(a[1]-c[1]);
      const shade=clamp(tone+(n[2]<0?-.55:.15),.1,6.8);
      for(let iy=loY;iy<=hiY;iy++)for(let ix=loX;ix<=hiX;ix++){
        if(coverage<1 && (bayer[(iy&3)*4+(ix&3)]+.5)/16>coverage)continue;
        const dx=ix+.5-c[0],dy=iy+.5-c[1],u=((b[1]-c[1])*dx+(c[0]-b[0])*dy)/det,v=((c[1]-a[1])*dx+(a[0]-c[0])*dy)/det,l=1-u-v;
        if(u<-.0001||v<-.0001||l<-.0001)continue;
        const s=u*uvs[0][0]+v*uvs[1][0]+l*uvs[2][0],t=u*uvs[0][1]+v*uvs[1][1]+l*uvs[2][1];
        let value=shade+(grain?.14*Math.sin(s*27+Math.sin(t*6))+.10*Math.sin(t*41+s*7):0);
        if(typeof grain==='string' && !compact){
          const endFace=grain==='end',columns=endFace?4:16;
          const cellX=clamp(s,0,.999999)*columns,cellY=clamp(t,0,.999999)*4;
          const col=endFace?15:Math.floor(cellX),row=grain==='top'?0:Math.floor(cellY);
          const layer=endFace?Math.floor(cellX):grain==='top'?Math.floor(cellY):3;
          const valueAtCell=matrixRows[layer*4+row][col];
          const fx=cellX%1,fy=cellY%1;
          value+=valueAtCell==='+'?.55:valueAtCell==='-'?-.65:.1;
          // Bevelled seams at voxel boundaries establish the cross-section at
          // small sizes. Engraved signs stay legible on the larger hero canvas.
          if(fx<.11||fy<.10)value+=.68;
          if(fx>.86||fy>.84)value-=1.45;
          const gx=Math.floor(fx*7)-2,gy=Math.floor(fy*8)-2;
          if(glyph(valueAtCell,gx,gy))value-=endFace?.78:1.45;
        }else if(grain&&!compact){
          const line=t*27+.48*Math.sin(s*8+t*3)+s*.42;
          if(line%1<.13)value-=.8;
          // Rows of tiny printed characters form a broken grain on the shaving.
          const gx=Math.floor(s*172),gy=Math.floor(t*34);
          if(gy>=14&&gy<19&&glyph(printed[Math.floor(gx/5)%printed.length],gx%5,gy-14))value-=1.95;
        }
        value=clamp(value,0,6.99);
        const ink=Math.floor(value)+((bayer[(iy&3)*4+(ix&3)]+.5)/16<value%1?1:0);
        put(ix,iy,u*a[2]+v*b[2]+l*c[2],ink,palette);
      }
    }
    const quad=(a,b,c,d,t0,t1,tone,grain=true,palette=inks)=>{
      face([a,b,c],[[t0,0],[t1,0],[t1,1]],tone,grain,palette);face([a,c,d],[[t0,0],[t1,1],[t0,1]],tone,grain,palette);
    };
    // The tool and blank withdraw while the same shaving takes on the logo's
    // W silhouette. Moving the two as a group keeps the cutting point attached.
    const target=carvingTarget();
    const ease=carving*carving*(3-2*carving);
    const sceneScale=.88+.12*ease,sceneDown=(1-ease)*.65;
    const scene=p=>[p[0]*sceneScale,p[1]+sceneDown,p[2]-.15*(1-ease)];
    const sceneQuad=(a,b,c,d,t0,t1,tone,grain=true,palette=inks)=>{
      coverage=clamp(ease*1.5,0,1);quad(scene(a),scene(b),scene(c),scene(d),t0,t1,tone,grain,palette);coverage=1;
    };
    // The edge, the fresh flat and the innermost point of the curl share a
    // contact point. On the return stroke the blade lifts before moving back.
    const wind=stage==='download'?.12+1.05*progress:({idle:.2,loading:.67,verify:1.2,ready:.48,thinking:.9,tool:1.1,generating:.72,benchmark:.4})[stage]??.3;
    const cycle=(time*.23+.34+.045*Math.sin(engage*Math.PI/2))%1,cut=cycle<.72;
    const step=cut?cycle/.72:(cycle-.72)/.28,travel=cut?step:1-step;
    const stroke=stage==='download'?clamp(progress/.18,.28,1):1;
    const smooth=travel*travel*(3-2*travel)*stroke;
    const cxEdge=.78-1.68*smooth,baseY=.28,top=baseY-.33;
    const lift=cut?0:.26*Math.sin(step*Math.PI);
    edgeX=cxEdge;edgeY=top-lift;
    // The billet has a hewn left tip, a long printed face and an end-grain cap.
    const sections=[[-1.91,.10,-.06],[-1.57,.23,-.025],[-1.22,.31,0],[-.91,.37,0]];
    const corners=[[-1,-.88],[-.88,-1],[.88,-1],[1,-.88],[1,.88],[.88,1],[-.88,1],[-1,.88]];
    const tones=[5.6,6.15,5.4,3.85,2.9,1.8,2.4,4.4];
    function billet(i,j){
      const [x,size,dy]=sections[i], [z,y]=corners[j%corners.length];
      return [x,baseY+dy+y*size,z*size*1.22];
    }
    if(ease>.025){
    // The tapered tip stays solid wood. The shaft is a stack of sixteen
    // cross-sections with four weights along each of its other two axes.
    for(let i=0;i<3;i++)for(let j=0;j<8;j++){
      sceneQuad(billet(i,j),billet(i+1,j),billet(i+1,j+1),billet(i,j+1),i/5,(i+1)/5,tones[j]+(j%2?-.3:.5));
    }
    const shaftStart=-.91,pitch=.158,last=15;
    const surface=(x,j)=>{const [z,y]=corners[j%8];return [x,baseY+y*.37,z*.37*1.22];};
    for(let slice=0;slice<=last;slice++){
      // The end slices part just enough to expose their darker cut planes.
      const reveal=slice===last?.064:slice===last-1?.02:0;
      const left=shaftStart+slice*pitch+reveal,right=left+pitch-(slice>=last-2?.018:.0035);
      for(let j=0;j<8;j++){
        const pattern=j===3?'front':j===1?'top':true;
        sceneQuad(surface(left,j),surface(right,j),surface(right,j+1),surface(left,j+1),slice/16,(slice+1)/16,tones[j],pattern);
      }
      if(slice>=last-2){
        for(let j=0;j<8;j++){
          const middle=[right+.0005,baseY,0];
          sceneQuad(surface(right,j),surface(right,j+1),middle,middle,0,1,2.05,false);
        }
      }
      if(slice===last){
        const end=right+.002,z=.37*1.22*.93,y=.37*.93;
        sceneQuad([end,baseY-y,-z],[end,baseY-y,z],[end,baseY+y,z],[end,baseY+y,-z],0,1,4.6,'end');
      }
    }
    // The fresh parallel knife marks lengthen immediately behind the blade.
    const fresh=(x,z)=>[x,top-.021+z*.035,z];
    sceneQuad(fresh(cxEdge,-.22),fresh(.95,-.18),fresh(.86,.25),fresh(cxEdge,.24),0,1,6.1);
    // The single flat blade is cool metal; the ferrule and dark handle sit
    // behind it. The polished bevel faces the viewer at the cutting edge.
    function knife(along,across,raised=0){
      return [cxEdge+along*.93+across*1.10,edgeY-along*.68-raised, .04+along*.035+across*.91];
    }
    const tip=knife(-.12,-.12),belly=knife(.24,.20),heel=knife(.71,.18),spine=knife(.73,-.20);
    sceneQuad(tip,spine,heel,belly,0,1,2.6,false,steel);
    sceneQuad(tip,knife(.27,.08,.018),knife(.68,.08,.018),heel,0,1,4.9,false,steel);
    sceneQuad(tip,belly,heel,knife(.25,.13,.021),0,1,6.0,false,steel);
    const handleSections=[[.73,.12],[.82,.17],[.91,.16],[1.02,.22],[1.43,.26],[1.57,.18],[1.62,.07]];
    const grip=(i,j)=>{const [u,r]=handleSections[i],ang=j*tau/8;return knife(u,Math.cos(ang)*r-.03,Math.sin(ang)*r);};
    for(let i=0;i<handleSections.length-1;i++)for(let j=0;j<8;j++){
      const ferrule=i<2,light=Math.cos(j*tau/8-.88);
      sceneQuad(grip(i,j),grip(i+1,j),grip(i+1,j+1),grip(i,j+1),i/6,(i+1)/6,
        ferrule?4.7+1.1*light:1.25+.9*light,ferrule?false:true);
    }
    }
    // Longitudinal fibres roll into a shaving immediately ahead of the edge.
    const growth=.12+.76*(cut?smooth:1)+.16*peel,radius=.13+.18*growth;
    const curl=(t,e)=>{
      const angle=t*tau*(.64+growth*.68)+.2;
      const endX=cut?cxEdge:-.90-step*.43,fall=cut?0:-Math.sin(step*Math.PI)*.31;
      const taper=cut?1:Math.max(.06,1-step);
      return [endX-.54*t*growth-radius*Math.sin(angle)+radius*Math.sin(.2),
        top-.04-.48*t*growth-radius*(1-Math.cos(angle))+fall,.11+t*.14+e*(.115-.072*t)*taper];
    };
    // Five rounded bends describe a single open W. A rolling face normal gives
    // each bend a light front and a darker returning edge, with a curled tip.
    const path=[
      [[-1.56,-.48],[-1.52,-.68],[-1.36,-.66],[-1.27,-.43]],
      [[-1.27,-.43],[-1.10,-.03],[-.91,.71],[-.72,.72]],
      [[-.72,.72],[-.52,.73],[-.29,-.30],[-.10,-.36]],
      [[-.10,-.36],[.11,-.40],[.29,.65],[.52,.68]],
      [[.52,.68],[.75,.71],[1.01,-.26],[1.24,-.54]],
      [[1.24,-.54],[1.39,-.74],[1.56,-.62],[1.49,-.47]]
    ];
    function center(t){
      const f=clamp(t,0,.999999)*path.length,k=Math.floor(f),v=f-k,u=1-v,s=path[k];
      const xy=i=>u*u*u*s[0][i]+3*u*u*v*s[1][i]+3*u*v*v*s[2][i]+v*v*v*s[3][i];
      const wobble=Math.sin(time*.7+6*t)*(.026+energy*.04);
      let x=xy(0),y=xy(1)+wobble,z=.09*Math.sin(t*tau*1.8+time*.46);
      if(stage==='reading'){
        // The two ends turn in sequence like the edge of a page.
        y-=.24*(.5+.5*Math.cos(t*tau-time*2.8));z+=.16*Math.sin(t*tau-time*2.8);
      }
      // The curl keeps winding while a layer is uploading, even between
      // progress messages. Its silhouette stays legible at hero resolution.
      if(loadingWeight>.002){
        const roll=t*tau-time*2.15;
        y+=loadingWeight*.23*Math.sin(roll);
        z+=loadingWeight*.35*Math.cos(roll);
      }
      if(writingWeight>.002){
        // Use horizontal distance, so every fold sees the same wavelength
        // and amplitude, including the short curves at the two tips.
        const phase=x*2.6-time*5.25;
        y+=writingWeight*.21*Math.sin(phase);
      }
      return [x,y,z];
    }
    function mark(t,e){
      const c=center(t),before=center(Math.max(0,t-.003)),after=center(Math.min(.999999,t+.003));
      const dx=after[0]-before[0],dy=after[1]-before[1],len=Math.hypot(dx,dy)||1;
      const twist=Math.sin(t*tau*2.04-.65+Math.sin(time*.65)*.22);
      const width=(.13+.06*Math.sin(Math.PI*t))*(.54+.46*Math.sin(Math.PI*t)**.4);
      return [c[0]-dy/len*width*e*(.87+.23*twist),c[1]+dx/len*width*e*(.87+.23*twist),
        c[2]+e*width*(.53-.17*twist)];
    }
    // Unroll the shaving into (x, arc length), then wrap each of its two
    // edges around the same horizontal drum. A bend and a tip reach the
    // horizon at different times. The drum itself is just a construction axis.
    const drumRadius=.83,anglePerUnit=1.88;
    function ribbonPoint(t,edge,under){
      const [x,y,z]=mark(t,edge);
      const flatDepth=z-(under ? .025 : 0);
      const point=[x,y,flatDepth];
      if(twirlWeight>.001){
        const angle=y*anglePerUnit-twirl;
        const radius=drumRadius+.24*z-(under ? .076 : 0);
        point[1]+=(radius*Math.sin(angle)-y)*twirlWeight;
        point[2]+=(radius*Math.cos(angle)-flatDepth)*twirlWeight;
      }
      const b=scene(curl(t,edge));return point.map((v,i)=>v+(b[i]-v)*ease);
    }
    const pieces=compact?(twirlWeight>.012?60:36):68;
    const section=t=>({left:ribbonPoint(t,-1,false),right:ribbonPoint(t,1,false),
      backLeft:ribbonPoint(t,-1,true),backRight:ribbonPoint(t,1,true)});
    let from=section(0);
    for(let i=0;i<pieces;i++){
      const a=i/pieces,b=(i+1)/pieces,to=section(b);
      const highlight=stage==='verify'?Math.max(0,1-Math.abs(a-progress)*9):0;
      const light=3.48+highlight+(stage==='reading'?1.55*Math.max(0,Math.cos(a*tau-time*2.8)):0)
        +1.65*Math.sin((a+b)*.5*tau*2.13+.4)+.62*Math.cos(a*31-time*.36);
      // Light the curved exterior from above and in front. The darker
      // interior shows through the open spaces when it rolls into view.
      const surfaceAngle=twirlWeight>.001?center((a+b)*.5)[1]*anglePerUnit-twirl:0;
      const keyLight=twirlWeight*(1.12*Math.cos(surfaceAngle+.68));
      const tone=light+(5.05+1.24*Math.cos(a*8.7)-light)*ease;
      quad(from.left,to.left,to.right,from.right,a,b,tone+keyLight);
      if(twirlWeight>.012){
        quad(from.backRight,to.backRight,to.backLeft,from.backLeft,a,b,tone-1.1+.46*keyLight);
        quad(from.backLeft,to.backLeft,to.left,from.left,a,b,4.5+.6*Math.sin(surfaceAngle),false);
      }
      quad(from.right,to.right,to.backRight,from.backRight,a,b,2.15+.7*Math.sin(a*19),false);
      from=to;
    }
    // A detached spiral and a pair of slivers tip away from the last cut.
    if(!compact&&ease>.2){
      const flight=(cycle+.35)%1,ox=-.56-flight*.56,oy=top-.43-Math.sin(flight*Math.PI)*.5;
      const offcut=(v,e)=>[ox+v*.35+.15*Math.cos(v*6.8-flight*2),oy+.13*Math.sin(v*6.8-flight*2),.18+v*.08+e*.052];
      for(let k=0;k<12;k++){const a=k/12,b=(k+1)/12;sceneQuad(offcut(a,-1),offcut(b,-1),offcut(b,1),offcut(a,1),a,b,4.5+1.2*Math.cos(a*7));}
    }
    for(const p of chips){
      const [x,y,z]=toScreen([p.x+p.dx*p.age,p.y+p.dy*p.age+p.age*p.age*.22,p.z+Math.sin(p.spin+p.age)*.16]);
      const size=compact?1:Math.max(1,Math.round(p.size*(1-p.age/2.2)));
      for(let gy=0;gy<5;gy++)for(let gx=0;gx<3;gx++)if(glyph(p.letter,gx,gy))
        for(let a=0;a<size;a++)for(let b=0;b<size;b++)put(Math.round(x)+gx*size+a,Math.round(y)+gy*size+b,z,Math.min(6,2+Math.floor(p.age*2)));
    }
    ctx.putImageData(img,0,0);
    return {wind,target};
  }
  function tick(now){
    if(!visible||still){frame=0;return;}
    const dt=last?Math.min(.18,(now-last)/1000):.08;
    const frameInterval=compact&&stage!=='thinking'&&stage!=='writing' ? .065 : .033;
    if(!last||timer||dt>=frameInterval){
      last=now;time+=dt*(stage==='download'?1.6:stage==='thinking'?1.35:stage==='verify'?1.85:stage==='loading'?1.5:stage==='tool'?1.7:1);
      loadingWeight+=((stage==='loading'?1:0)-loadingWeight)*(1-Math.exp(-dt*5));
      twirlWeight+=((stage==='thinking'?1:0)-twirlWeight)*(1-Math.exp(-dt*8));
      writingWeight+=((stage==='writing'?1:0)-writingWeight)*(1-Math.exp(-dt*9));
      if(stage==='thinking')twirl=(twirl+dt*tau/2.25)%tau;
      else if(twirlWeight>.002)twirl=(twirl+dt*tau/2.25*twirlWeight)%tau;
      else twirl=0;
      px+=(aimX-px)*.12;py+=(aimY-py)*.12;energy=Math.max(0,energy-dt*.75);
      for(const p of chips)p.age+=dt;while(chips.length&&chips[0].age>2.2)chips.shift();
      const {wind,target}=draw();
      peel+=(wind-peel)*(1-Math.exp(-dt*2.7));
      carving+=(target-carving)*(1-Math.exp(-dt*2.9));engage=Math.max(0,engage-dt);
    }
    schedule();
  }
  function schedule(){
    // GPU uploads can delay the browser's animation-frame signal to workers.
    // While loading, keep the software canvas on its own clock.
    timer=stage==='loading'&&typeof document==='undefined';
    frame=timer?setTimeout(()=>tick(performance.now()),32):requestAnimationFrame(tick);
  }
  function wake(){
    if(frame){if(timer)clearTimeout(frame);else cancelAnimationFrame(frame);}
    frame=0;last=0;
    if(visible&&!still)schedule();
  }
  carving=carvingTarget();resize();draw();wake();
  return {
    change,burst,
    point(x,y){aimX=x;aimY=y;},
    engage(){engage=2.4;},
    compact(small){if(small!==compact){compact=small;resize();draw();wake();}},
    motion(onScreen,stationary){if(visible!==onScreen||still!==stationary){visible=onScreen;still=stationary;wake();}}
  };
}
