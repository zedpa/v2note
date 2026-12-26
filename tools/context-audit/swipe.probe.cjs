// Node 22, Chrome. Run with the candidate TSX file and an output directory.
const { readFileSync, writeFileSync, mkdirSync } = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const { chromium } = require('@playwright/test')
const { createRequire } = require('node:module')
const esbuild = createRequire(require.resolve('tsx'))('esbuild')
const out = process.argv[3]
mkdirSync(out, {recursive:true})
const write = (name, v) => writeFileSync(path.join(out, name), v)
function build(file){
  const input=readFileSync(file,'utf8')
  const result=ts.transpileModule(input,{fileName:'component.tsx',reportDiagnostics:true,compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,removeComments:true
  }})
  if(result.diagnostics.some(d=>d.category===ts.DiagnosticCategory.Error))throw Error('syntax')
  return result.outputText
}
const baseline=build('features/todos/components/swipeable-task-item.tsx')
write('base.js',baseline)
async function run() {
  const browser = await chromium.launch({channel:'chrome'})
  try {
    const page = await browser.newPage({hasTouch:true})
    await page.route('**/*', route => route.abort())
    const issues = []
    page.on('pageerror', e=>issues.push(e.message.slice(0,120)))
    const runtime = esbuild.buildSync({bundle:true,write:false,define:{'process.env.NODE_ENV':'"development"'},
      stdin:{resolveDir:process.cwd(),contents:"window.deps={React:require('react'),createRoot:require('react-dom/client').createRoot, jsx:require('react/jsx-runtime'),icons:require('lucide-react')}"},
    })
    await page.addScriptTag({content:runtime.outputFiles[0].text})
    let compiled
    try {
      compiled=build(process.argv[2])
    } catch {
      write('probes.json',JSON.stringify({results:Array(16).fill(0), reason:['syntax']}))
      return
    }
    write('build.js',compiled)
    const report=await page.evaluate(compiled=>{
      const {React,createRoot,jsx,icons}=window.deps
      const {act,createElement:h}=React
      window.IS_REACT_ACT_ENVIRONMENT=true
      const results=Array(16).fill(0)
      const reason=[]
      try{
      if (/\b(process|eval|globalThis|Function|fetch|XMLHttpRequest|WebSocket|localStorage|child_process)\b/.test(compiled))throw Error('disallowed')
      const modules={'react':React,'react/jsx-runtime':jsx,'lucide-react':icons,
       './task-item':{TaskItem:()=>h('div',{'data-testid':'task-item'},'test')},
       '@/shared/lib/haptics':{hapticsImpactLight:async()=>{},hapticsNotifySuccess:async()=>{},hapticsNotifyWarning:async()=>{}}}
      const exposed={}
      new Function('require','exports',compiled)(key=>{if(!Object.hasOwn(modules,key))throw Error('dependency');return modules[key]},exposed)
      const {SwipeableTaskItem:Component}=exposed
      function fixture(done=false){
       const el=document.createElement('div')
       document.body.append(el)
       const root=createRoot(el)
       const writes=[],states=[]
       function Parent(){
        const [open,setOpen]=React.useState(null)
        return h(Component,{todo:{done,id:'a',text:'test'},onToggle:id=>writes.push(id),onPostpone:()=>writes.push('p'),onRemove:()=>writes.push('r'),openId:open,onOpenChange:id=>{states.push(id);setOpen(id)}})
       }
       act(()=>root.render(h(Parent)))
       const card=el.querySelector('[data-testid=task-item]').parentElement
       const pos=()=>Number(card.style.transform.match(/translateX\(([-\d.]+)px\)/)?.[1]??NaN)
       let x=0,y=0,disposed=false
       function send(type,dx=x,dy=y){
        x=dx;y=dy
        const t=new Touch({target:card,identifier:7,clientX:200+x,clientY:150+y})
        const touches=type==='end'||type==='cancel'?[]:[t]
        const ev=new TouchEvent('touch'+type,{bubbles:true,cancelable:true,touches,changedTouches:[t],targetTouches:touches})
        act(()=>{card.dispatchEvent(ev)})
        return ev.defaultPrevented
       }
       const start=()=>send('start',0,0),move=(x,y=0)=>send('move',x,y),end=()=>send('end'),cancel=()=>send('cancel')
       function swipe(...dx){start();dx.forEach(d=>move(d));end()}
       return {writes,states,start,move,end,cancel,swipe,pos,clean(){if(!disposed){act(()=>root.unmount());el.remove();disposed=true}}}
      }
      function check(i,body,done=false){
       let f
       try{f=fixture(done);results[i-1]=Number(Boolean(body(f)))}catch(e){reason.push([i,String(e).slice(0,180)])}finally{f?.clean()}
      }
      check(1,f=>f.pos()===0)
      check(2,f=>{f.swipe(20,55,101);return f.writes.join()==='a'&&f.pos()===0})
      check(3,f=>{f.swipe(80);return !f.writes.length&&f.pos()===0})
      check(4,f=>{f.swipe(-70);return f.pos()===-120&&!f.writes.length&&f.states.at(-1)==='a'})
      check(5,f=>{f.swipe(-60);return f.pos()===0&&!f.writes.length})
      check(6,f=>{f.start();const prevented=f.move(13,55);f.move(104,68);f.end();return !prevented&&!f.writes.length&&f.pos()===0})
      check(7,f=>{f.swipe(98);return !f.writes.length&&f.pos()===0},true)
      check(8,f=>{f.start();f.move(98);f.cancel();return !f.writes.length&&f.pos()===0})
      check(9,f=>{f.start();f.move(-101);f.cancel();return !f.writes.length&&f.pos()===0})
      check(10,f=>{f.swipe(-74);f.start();f.move(45);f.cancel();return f.pos()===-120&&f.states.at(-1)==='a'&&!f.writes.length})
      check(11,f=>{f.start();f.move(103);f.cancel();f.swipe(103);return f.writes.join()==='a'&&f.pos()===0})
      check(12,f=>{f.swipe(-95);f.start();f.move(17);const a=f.pos();f.move(33);return a===-103&&f.pos()===-87})
      check(13,f=>{f.swipe(-96);f.swipe(12,20,35);return f.pos()===-120&&!f.writes.length&&f.states.at(-1)==='a'})
      check(14,f=>{f.swipe(-91);f.swipe(21,52,76);return f.pos()===0&&f.states.at(-1)===null&&!f.writes.length})
      check(15,f=>{for(let j=0;j<25;j++){f.start();f.move(j%2?-115:109);f.cancel();if(f.pos()!==0)return false}return !f.writes.length})
      check(16,f=>{f.start();f.move(91);f.clean();f.end();f.swipe(98);return !f.writes.length})
      }catch(e){reason.push(String(e))}
      if (!results[0])results.fill(0)
      
      return {results,reason}
    },compiled)
    report.issues=issues
    write('probes.json',JSON.stringify(report))
    console.log(report.results.join(''), report.results.reduce((a,b)=>a+b,0),issues.length)
  } finally { await browser.close() }
}
run().catch(error=>{console.error(error);process.exitCode=1})
