// Production BubbleApp and image canvas, with system consent and transport simulated.
export async function verifyBubbleLook({js, check, until}) {
	await js(`(() => {
		const s = window.__vision = {once:true,active:false,epoch:0,calls:[],samples:0,stops:[]}
		window.BubbleWindow = {followPreview(x,y){s.gaze=[x,y]}}
		window.NoriLook = {
			opened() { const result=s.once; s.once=false; return result },
			supported:()=>true, status:()=>s.active?"active":"idle", version:()=>String(s.epoch),
			start(){ s.active=true; s.epoch++ }, stop(){ s.active=false; s.frame=null },
			sample(){ s.samples++; s.frame={image:window.__imageData,lease:String(s.epoch)} },
			take(){ const frame=s.frame; s.frame=null; return JSON.stringify(frame||{}) },
		}
		Object.assign(window.NoriChat,{
			chatRequest(){throw Error("unexpected plain request")},
			chatRequestForLook(id,base,key,model,json,thinking,lease){s.calls.push({id,body:JSON.parse(json),lease})},
			chatRequestStop(id){s.stops.push(id)},
		})
		s.respond=()=>window.__noriChatRes?.(JSON.stringify({requestId:s.calls.at(-1).id,ok:true,content:"临时视觉回答"+s.calls.length}))
		s.ask=()=>{const el=document.querySelector(".bubble-look input");el.value="临时视觉追问";el.dispatchEvent(new Event("input",{bubbles:true}))}
		window.dispatchEvent(new Event("nori-open-look"))
	})()`)
	const preview = () => until(() => js('document.querySelector(".bubble-look canvas")?.width===20'), "bubble preview")
	const click = name => js(`[...document.querySelectorAll("button")].find(b=>b.textContent.trim()===${JSON.stringify(name)}).click()`)
	const send = async n => {
		await js('(()=>{const b=document.querySelector(".bubble-look .primary");b.click();b.click()})()')
		await until(() => js(`__vision.calls.length===${n}`), "vision request " + n)
	}
	await preview()
	check("pet shortcut takes one local frame without sending or requiring a question", await js(
		'__vision.samples===1 && !__vision.calls.length && !document.querySelector(".bubble-look input")'))
	await js(`(()=>{
		const canvas=document.querySelector(".bubble-look canvas"), r=canvas.getBoundingClientRect()
		canvas.setPointerCapture=()=>{}
		for(const [type,f] of [["pointerdown",.2],["pointerup",.8]]) canvas.dispatchEvent(new PointerEvent(type,{
			isPrimary:true,pointerId:7,clientX:r.left+r.width*f,clientY:r.top+r.height*f}))
	})()`)
	check("mask covers preview pixels and gaze follows selection", await js('__vision.gaze.every(n=>n>0 && n<1) && document.querySelector(".bubble-look canvas").getContext("2d").getImageData(10,20,1,1).data[0]===20'))
	await click("陪我看")
	await js("__vision.ask()")
	await click("改为单次")
	await send(1)
	await js("__vision.respond()")
	await until(() => js('!__vision.active && document.querySelector(".bubble-look").textContent.includes("临时视觉回答1")'), "one-shot answer")
	check("one-shot releases consent after a single masked JPEG", await js(
		'!JSON.stringify(__vision.calls[0]).includes("临时视觉追问") && __vision.calls[0].lease==="1" && __vision.calls[0].body.at(-1).content[1].image_url.url.startsWith("data:image/jpeg") && !document.querySelector(".bubble-look canvas")'))
	await click("回聊天")
	const live = async () => {
		await js('document.querySelector(".bubble-options").click()')
		await click("看这里")
		await preview()
	}
	await live()
	await send(2)
	await js("__vision.respond()")
	for(let n=3;n<=7;n++){
		await until(() => js('!!document.querySelector(".bubble-look input")'), "text question")
		await js("__vision.ask()")
		if(n===4) { await click("看新画面"); await preview() }
		await send(n)
		await js("__vision.respond()")
	}
	check("live mode reuses consent, bounds context and spends no frames on text turns", await js(`
		!__vision.active && __vision.samples===3 && __vision.calls.length===7 &&
		__vision.calls.slice(1).every(({lease,body},i)=>lease==="2" && body.length<=6 &&
			(JSON.stringify(body).match(/image_url":/g)||[]).length===(i===0||i===2?1:0)) &&
			__vision.calls[2].body[2].content==="临时视觉回答2"`))
	await click("回聊天")
	await live()
	await send(8)
	await js("window.NoriLook.stop()")
	await until(() => js('__vision.stops.includes(__vision.calls.at(-1).id)'), "native stop cancels vision call")
	await js("__vision.respond()")
	check("no late vision reply, persistent image, question or answer", await js(`
		!document.querySelector(".bubble-look").textContent.includes("临时视觉回答") &&
		!JSON.stringify(__files).includes("data:image/") && !JSON.stringify(localStorage).includes("临时视觉")`))
	await js("window.__noriChatBack()")
	await live()
	await js('window.dispatchEvent(new Event("nori-app-pause"))')
	check("leaving a preview discards it without upload and returns to regular chat", await js(
		'!__vision.active && __vision.calls.length===8 && !document.querySelector(".bubble-look") && !!document.querySelector(".bubble-input")'))
	await js(`delete window.NoriLook;delete window.BubbleWindow;delete window.NoriChat.chatRequest;
		delete window.NoriChat.chatRequestForLook;delete window.NoriChat.chatRequestStop`)
}
