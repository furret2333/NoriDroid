<script setup lang="ts">
import {onMounted,onUnmounted,ref} from "vue"
const booth = ref<HTMLElement>()
let cleanup: (()=>void) | undefined
onMounted(() => {
	const box = booth.value!, stage = box.closest<HTMLElement>(".stage-root"), host = stage?.querySelector<HTMLElement>(".l2d-host"), scroll = box.closest(".radio-page")
	if (!stage || !host || !scroll) return
	const fit = () => {
		const rect = box.getBoundingClientRect(), viewport = stage.getBoundingClientRect()
		if (!viewport.height || !viewport.width) return
		const scale = Math.min((rect.height-8)/viewport.height,(rect.width-8)/viewport.width)
		host.style.setProperty("--radio-fit",String(scale))
		host.style.setProperty("--radio-x",(rect.left-viewport.left+(rect.width-viewport.width*scale)/2)+"px")
		host.style.setProperty("--radio-y",(rect.top-viewport.top+4)+"px")
	}
	const observer = new ResizeObserver(fit); observer.observe(box); observer.observe(stage); scroll.addEventListener("scroll",fit,{passive:true}); fit()
	cleanup = () => { observer.disconnect(); scroll.removeEventListener("scroll",fit); for (const key of ["--radio-fit","--radio-x","--radio-y"]) host.style.removeProperty(key) }
})
onUnmounted(()=>cleanup?.())
</script>
<template><div ref="booth" class="booth" aria-label="主播窗"><span>STUDIO 01</span><strong>Nori 直播间</strong><i>● FM</i></div></template>
