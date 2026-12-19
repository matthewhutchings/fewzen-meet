function fewzenFrame(ctx,W,H,t,level,status) {
  const active=level>.025, r=H*(.181+.009*Math.sin(t*2)+.029*level)
  const hue=active?183:status==='thinking'?252:159
  const bg=ctx.createRadialGradient(W/2,H*.43,0,W/2,H*.43,H*.69)
  bg.addColorStop(0,'#134a45'); bg.addColorStop(.58,'#082023'); bg.addColorStop(1,'#041318')
  ctx.fillStyle=bg;ctx.fillRect(0,0,W,H)
  ctx.save()
  ctx.translate(W/2,H*.42);ctx.globalCompositeOperation='lighter'
  ctx.lineWidth=H/460
  for(let i=0;i<29;i++){
    ctx.beginPath()
    const k=i/29
    for(let j=0;j<=96;j++){
      const a=j*Math.PI/48
      const d=r*(.78+.22*k+.145*Math.sin(a*3+t+4*k)+.091*Math.cos(2*a-t*1.4+6*k))
      ctx.lineTo(Math.cos(a)*d,Math.sin(a)*d)
    }
    ctx.strokeStyle='hsla('+(hue+i*1.6)+',94%,62%,.27)';ctx.stroke()
  }
  ctx.restore()
  ctx.textAlign='center';ctx.fillStyle='#effff8';ctx.font='600 '+H*.066+'px sans-serif'
  ctx.fillText('Fewzen AI',W/2,H*.78)
  ctx.font=H*.03+'px sans-serif';ctx.fillStyle='#a0e7d5'
  ctx.fillText((active?'Speaking':status==='thinking'?'Thinking':'Listening')+'  ·  Recording audio and video',W/2,H*.855)
}
