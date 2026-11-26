import {computed, onMounted, onUnmounted, ref, watch} from "vue"
import {evergreenTopics, mergeTopics, podcasts, releases, type Topic} from "../services/radio/feed"

export function useRadioFeed(interests: () => string[]) {
	const items = ref<Topic[]>([]), results = ref<Topic[]>()
	const query = ref(""), following = ref(false), updated = ref(0), notice = ref("")
	const refreshing = ref(false), searching = ref(false)
	const key = "radio.feed.v1"
	let refreshJob: AbortController | undefined, searchJob: AbortController | undefined
	const matches = (item: Topic, term: string) => [item.title,item.summary,item.category,item.source].join(" ").toLowerCase().includes(term.toLowerCase())
	const visible = computed(() => results.value ?? [...items.value,...evergreenTopics].filter(item => matches(item, query.value.trim()) && (!following.value || interests().some(term => matches(item,term)))))
	watch([query,following], () => { searchJob?.abort(); results.value = undefined; notice.value = "" }, {flush:"sync"})
	async function refresh() {
		if (refreshing.value) return
		const job = refreshJob = new AbortController(); refreshing.value = true; notice.value = ""
		const timer = setTimeout(() => job.abort(),12000)
		try {
			const batch = await Promise.allSettled([podcasts("科技","科技与好奇",job.signal), podcasts("音乐","音乐与声音",job.signal), releases(job.signal)])
			if (refreshJob !== job) return
			const fresh = batch.flatMap(result => result.status === "fulfilled" ? result.value : [])
			if (!fresh.length) { notice.value = "来源暂未返回内容，仍可浏览本机选题"; return }
			items.value = mergeTopics([...items.value,...fresh]); updated.value = Date.now()
			if (batch.some(result => result.status === "rejected")) notice.value = "部分来源未更新"
			try { localStorage.setItem(key,JSON.stringify({items:items.value,updated:updated.value})) } catch { notice.value = "已更新，本机缓存未保存" }
		} finally { clearTimeout(timer); refreshing.value = false }
	}
	async function search() {
		const term = query.value.trim(); if (!term) return
		searchJob?.abort(); const job = searchJob = new AbortController(); searching.value = true; notice.value = ""
		const timer = setTimeout(() => job.abort(),12000)
		try { const found = await podcasts(term,"播客检索",job.signal); if (!job.signal.aborted && searchJob === job) results.value = mergeTopics(found) }
		catch { if (searchJob === job && term === query.value.trim()) notice.value = "联网检索未完成，仍显示本机结果" }
		finally { clearTimeout(timer); if (searchJob === job) searching.value = false }
	}
	onMounted(() => {
		try { const saved = JSON.parse(localStorage.getItem(key) || "{}"); items.value = mergeTopics(saved.items || []); updated.value = Number(saved.updated) || 0 } catch { items.value = [] }
		if (!items.value.length || Date.now() - updated.value > 1800000) void refresh()
	})
	onUnmounted(() => { refreshJob?.abort(); refreshJob = undefined; searchJob?.abort(); searchJob = undefined })
	return {query,following,visible,results,updated,notice,refreshing,searching,refresh,search}
}
