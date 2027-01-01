import {nextTick, onBeforeUnmount, onMounted, ref, watch, type Ref} from "vue"
import type {ChatControls} from "./useChatControls"
import {takeRadioQuote} from "../services/chat/replySource"

interface ChatNav {
	tools: ChatControls
	imageMenu: Ref<boolean>
	sideRail: Ref<boolean>
	chatOpen: Ref<boolean>
	panel: Readonly<Ref<string>>
	closePanel: () => void
	seedRadio: (source: {messageId: string; title: string; summary: string}) => void
	openRadio: () => void
	jump: (id: string) => Promise<void>
	notify: (text: string) => void
}

/** 只管理临时聊天动作和返回原句。节目和编辑内容始终由电台持有。 */
export function useChatNavigation(nav: ChatNav) {
	const sourceChat = ref("")
	const returning = ref(false)
	const goBack = () => {
		if (nav.tools.menu && !nav.panel.value) { nav.tools.menu = ""; return true }
		if (nav.imageMenu.value) { nav.imageMenu.value = false; return true }
		if (nav.sideRail.value) { nav.sideRail.value = false; return true }
		if (nav.panel.value) { nav.closePanel(); return true }
		if (returning.value) { nav.openRadio(); return true }
		if (nav.chatOpen.value) { nav.chatOpen.value = false; return true }
		return false
	}
	const jumpFromRadio = async (id: string) => {
		if (!id || id !== sourceChat.value) return
		returning.value = true
		await nav.jump(id)
	}
	const take = () => {
		try {
			const quote = takeRadioQuote()
			if (quote) nav.seedRadio(quote)
		} catch { nav.notify("未能核对悬浮窗原句，电台草稿已保留。") }
	}
	const bridge = window as Window & {__noriChatBack?: () => boolean}
	watch(nav.panel, next => {
		if (next) nav.tools.menu = ""
		if (next === "radio") returning.value = false
	})
	onMounted(() => {
		bridge.__noriChatBack = goBack
		window.addEventListener("nori-app-resume", take)
		window.addEventListener("focus", take)
		void nextTick(take)
	})
	onBeforeUnmount(() => {
		if (bridge.__noriChatBack === goBack) delete bridge.__noriChatBack
		window.removeEventListener("nori-app-resume", take)
		window.removeEventListener("focus", take)
	})
	return {sourceChat, returning, jumpFromRadio}
}
