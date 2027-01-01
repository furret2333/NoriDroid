<template>
	<div
		ref="stageRoot"
		class="stage-root"
		:class="[uiSoft ? 'ui-soft' : 'ui-tide', stageTodClass, {portrait: portraitLayout, 'keyboard-open': keyboardOpen}]"
		:style="{'--chat-keyboard-inset': keyboardInset + 'px'}"
		@pointerdown="closeChatMenusOutside"
		@touchstart.passive="onTouchStart"
		@touchmove.passive="onTouchMove"
		@touchend.passive="onTouchEnd"
		@touchcancel.passive="onTouchEnd"
	>

		<div ref="rippleHost" class="ripple-host"></div>

		<!-- 手指触摸追踪: 半透明磨砂小白点跟随手指 -->
		<div ref="touchDotHost" class="touch-dot-host"></div>

		<!-- 两种背景位于 Live2D 下方，由控制器保证只有一种运行。 -->
		<canvas ref="dataseaCanvas" class="datasea-bg" v-show="visibleBackground === 'datasea'"></canvas>
		<canvas ref="deepseaCanvas" class="datasea-bg deepsea-bg" v-show="visibleBackground === 'deep-sea'"></canvas>
		<div v-if="footlight" class="deepsea-footlight" :style="{left: footlight.x + 'px', top: footlight.y + 'px', width: footlight.width + 'px', height: footlight.height + 'px'}" aria-hidden="true"></div>

		<!-- 命中区域调试显示 (测试用): 实时显示当前触摸命中的区域 + 抚摸进度/完成次数 -->
		<div v-if="hitDebug && hitZoneText" class="hit-debug">命中：{{ hitZoneText }}<span v-if="petDebugText"> ｜ {{ petDebugText }}</span></div>

		<!-- 番茄钟悬浮窗 (拖拽移动 / 右下角缩放 / 可折叠; 组件根截断 pointer 事件, 不惊动摸头与双指手势) -->
		<PomodoroWidget
			v-if="!studyOpen && pomoWidgetOn && pomo.phase !== 'idle' && panel !== 'pomo' && panel !== 'pomoStats'"
			:model="pomodoroModel" />



		<div ref="l2dHost" class="l2d-host" :class="{changing: loading}"></div>


		<transition name="fade">
			<div v-if="touchBubble" class="touch-bubble">{{ touchBubble }}</div>
		</transition>


		<transition name="ai">
			<div v-if="!portraitLayout && !panel && !chatOpen && (portraitReply || aiBubble)" class="ai-bubble">
				<div class="ai-bubble-head"><span class="ai-bubble-dot"></span>Nori</div>
				<ReplyPreview class="ai-bubble-txt" :text="portraitReply || aiBubble" :source="landscapeSource" @click="landscapeSource ? jumpToBookmark(landscapeSource) : openPortraitHistory()" />
			</div>
		</transition>

		<div class="topbar" v-show="panel !== 'touch' && panel !== 'tts' && panel !== 'radio'">
			<button
				type="button"
				class="tag"
				:class="{locked: canvasLocked}"
				:title="canvasLocked ? '点击选择形象；长按或按空格解锁画布' : '点击选择形象；长按或按空格锁定画布'"
				@pointerdown="onModelTagDown"
				@pointermove="onModelTagMove"
				@pointerup="cancelModelTagPress()"
				@pointercancel="cancelModelTagPress(true)"
				@lostpointercapture="cancelModelTagPress(true)"
				@contextmenu.prevent
				@keydown.space.prevent="onModelTagSpace"
				@keyup.space.prevent
				@click="onModelTagClick"
			>
				<span>{{ ready ? (currentModel?.name || currentModelId || "选择形象") : "选择形象" }}</span>
				<span class="tag-hint">{{ canvasLocked ? '已锁定 · 长按解锁' : '长按锁定' }}</span>
			</button>
			<button v-if="!panel && (bgmPlaying || musicNeedsResume)" class="stage-music" :aria-label="bgmQuickActionLabel" @click="onBgmQuickToggle">{{ musicNeedsResume ? '▶' : 'Ⅱ' }} 音乐</button>
			<div v-if="error" class="err" @click="error = ''">{{ error }} ✕</div>
			<div v-else-if="loading" class="loading">{{ loadingMsg }}</div>
			<StageLivePill v-else
				:radio-active="radio.active" :radio-buffering="radio.state === 'buffering'"
				:radio-job="radio.job" :radio-format="radio.selected?.format ?? radio.format"
				:radio-title="radio.selected?.title ?? radio.title"
				:pomo-phase="pomoWidgetOn ? 'idle' : pomo.phase" :pomo-paused="pomo.paused" :pomo-time="pomoFmt"
				:mem-organizing="memoryPanel.memOrganizing"
				@open="openPanel($event)" @pause-radio="radio.pause()" />
		</div>


		<AudioRouteNotice v-if="audioInterrupted && !chatTools.silent && !studyOpen && (!panel || panel === 'tts')" @resume="resumeAudio" />
		<RadioPage @discuss="previewDiscussion" v-if="panel === 'radio' || radio.job" v-show="panel === 'radio'" :radio="radio"
			:audio-interrupted="audioInterrupted" :silent="chatTools.silent" @resume-audio="resumeAudio"
			:focus-quiet="pomoQuietHeld" :quiet-mode="cfg.quietMode" @unsilence="chatTools.setSilent(false)"
			@release-focus="pomoAction('quietRestore')" @disable-quiet="cfg.quietMode = 'off'; onQuietModeChange()"
			:source-chat="sourceChat" @return-chat="jumpFromRadio"
			@source="openExternalUrl" @feedback="!quietActive() && !pomoQuietHeld && playSfx()" @close="requestBack" />
		<ChatPanel ref="chatPanelRef"
			v-model:draft="draft" v-model:chat-open="chatOpen"
			v-model:image-menu="imageMenu" v-model:pending-image="pendingImage"
			:portrait-layout="portraitLayout" :keyboard-open="keyboardOpen"
			:panel-open="!!panel" :portrait-reply="portraitReply" :portrait-reply-source="portraitReplySource"
			:model-name="curModelName" :chat-streaming="chatStreaming"
			:touch-streaming="touchStreaming" :speaking="speaking" :typing="typing"
			:messages="messages" :chat-font-p-x="chatFontPX"
			:tools="chatTools" :history-failure="historyFailure" :radio-return="returning"
			@retry-save="saveReplies" @retry-queued="retryQueued" @return-radio="openPanel('radio')"
			:bubble-width-num="bubbleWidthNum" :pending="pendingQueue" :following-chat="followingChat" :diary-reference="diaryReference" :discussion="discussion" @remove-material="discussion = ''"
			:model-ready="modelReady" :image-picking="imagePicking" :image-previews="imagePreviews"
			@open-history="openPortraitHistory" @jump="jumpToBookmark" @configure="configureChat" @toggle-history="toggleChat"
			@stop-generate="stopGenerate" @stop-speech="stopTTS"
			@latest="scrollChatBottom" @scroll-history="onChatScroll" @cancel-queued="cancelQueued"
			@recall-continuation="recallContinuation" @remove-diary="diaryReference = ''"
			@composer-focus="onComposerFocus(); stageCue('input')" @composer-blur="onComposerBlur"
			@input-enter="onInputEnter" @choose-image="chooseImage"
			@look-here="lookPanel?.open()" @poke="pokeNori" @send="send" @focus-session="openFocusFromChat(draft, messages)" @bookmarks="openBookmarks" />

		<div v-if="portraitLayout && !panel" v-show="sideRailOpen" class="side-rail-mask" @pointerdown.stop="sideRailOpen = false"></div>
		<nav v-if="portraitLayout && !panel" class="side-rail" :class="{open: sideRailOpen}" aria-label="功能菜单" @pointerdown="onDockPress" @keydown.esc="sideRailOpen = false">
			<button class="side-rail-handle" type="button" :aria-expanded="sideRailOpen" aria-controls="side-rail-items" :aria-label="sideRailOpen ? '收起功能菜单' : '展开功能菜单'" @click="sideRailOpen = !sideRailOpen; imageMenu = false">
				<svg viewBox="0 0 24 24" aria-hidden="true" :class="{expanded: sideRailOpen}"><path d="m14 6-6 6 6 6" /></svg>
			</button>
			<Transition name="rail">
				<div id="side-rail-items" v-show="sideRailOpen" class="side-rail-items">
					<button v-for="item in stageActions" :key="item.panel" class="side-action ripple" :class="{'study-entry': item.panel === 'study'}" @click="openPanel(item.panel)">
						<img :src="item.icon" alt="" draggable="false" /><span>{{ item.label }}</span>
					</button>
				</div>
			</Transition>
		</nav>

		<div class="dock" v-show="!portraitLayout && panel !== 'touch' && panel !== 'tts' && panel !== 'radio'" @pointerdown="onDockPress">
			<button v-for="item in stageActions" :key="item.panel" class="fab ripple" :class="{'study-entry': item.panel === 'study'}" @click="openPanel(item.panel)">
				<img class="fab-ico" :src="item.icon" alt="" /><span class="fab-label">{{ item.label }}</span>
			</button>
			<button class="fab ripple" @click="toggleChat">
				<img class="fab-ico" :src="DOCK_ICONS.chat" alt="" draggable="false" />
				<span class="fab-label">对话</span>
			</button>
		</div>


		<Transition name="fade">
		<TouchSettingsPage v-if="panel === 'touch'"
			v-model:selected-touch-id="selectedTouchId"
			:cfg="cfg" :touch-areas="touchAreas" :touch-custom-expanded="touchCustomExpanded"
			:touch-drawing="touchDrawing" :touch-testing="touchTesting" :touch-adjusting="touchAdjusting"
			:touch-draft="touchDraft" :draft-ready="draftReady" :touch-enabled="touchEnabled"
			:touch-cooldown-text="touchCooldownText" :touch-editing-id="touchEditingId"
			:can-undo="!!deletedTouch" :busy="touchReplyBusy()" :touch-bubble="touchBubble"
			:touch-reply-preview="touchReplyPreview" :touch-streaming="touchStreaming" :box-style="boxStyle"
			@close="leaveTouch" @pet-touch-setting="onPetTouchSetting" @custom-toggle="onTouchCustomToggle"
			@toggle-draw="toggleTouchDraw" @toggle-adjust="toggleTouchAdjust" @toggle-testing="toggleTouchTesting"
			@set-enabled="setTouchEnabled" @add="onTouchAdd" @update="onTouchUpdate" @edit="beginTouchEdit"
			@preview="previewTouchEdit" @cancel-edit="cancelTouchEdit" @undo="undoTouchRemove"
			@remove="onTouchRemove" @test="onTouchTest" @reset-draft="resetTouchDraft" />
		</Transition>

		<Transition name="fade">
		<TtsSettingsPage v-if="panel === 'tts'" :cfg="cfg" :model="voiceSettings" :speaking="speaking"
			:save-failed="saveFailed" @close="requestBack" @volume-change="applyTtsVolume" @persist="persistSettings"
			@stop="stopTTS" />
		</Transition>

		<transition name="sheet">
			<div v-if="settingsMounted || sheetVisible" v-show="sheetVisible" class="sheet-mask" @click.self="requestBack">
				<div class="sheet" :class="{'diary-sheet': panel === 'diary', 'focus-sheet': panel === 'pomo' || panel === 'pomoStats'}">
					<div class="sheet-head">
						<span class="sheet-title">{{ panelTitle(panel) }}</span>
						<div v-if="panel === 'settings'" class="settings-bgm-player" :class="{ 'is-playing': bgmCanSkip }">
							<span class="settings-bgm-copy">
								<b>{{ bgmQuickTrack }}</b>
								<small>{{ bgmQuickStatus }}</small>
							</span>
							<span class="settings-bgm-icon" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span>
							<button class="settings-bgm-control" type="button" :aria-label="bgmQuickActionLabel" :title="bgmQuickActionLabel" @click="onBgmQuickToggle"><span aria-hidden="true">{{ bgmState === 'missing' && cfg.bgmEnabled ? '↻' : cfg.bgmEnabled && !musicNeedsResume ? 'Ⅱ' : '▶' }}</span></button>
							<button class="settings-bgm-control settings-bgm-next" type="button" aria-label="换一首" title="换一首" :disabled="!bgmCanSkip" @click="onBgmNext">⏭</button>
						</div>
						<button class="x" :aria-label="depth ? '返回' : '关闭'" @click="requestBack">{{ depth ? '‹' : '✕' }}</button>
					</div>
					<div ref="sheetBody" class="sheet-body">

						<CompanionMenu v-if="panel === 'study' || panel === 'recall'" :study="panel === 'study'" :busy="pomoBusy"
							:active="pomo.phase === 'idle' ? '' : (pomo.paused ? '已暂停' : pomoPhaseText) + ' · ' + pomoFmt"
							@open="openPanel" @bookmarks="openBookmarks(null)" @room="joinRoom" :mute="pomoCfg.quietFocus" @free="openPanel('pomo'); pomoAction('free')" @quick="openPanel('pomo'); pomoAction('quick25')"
							@stats="pomoAction('stats')" @goal="openFocusFromChat(draft, messages)" />
						<ModelPanels v-else-if="panel === 'model' || panel === 'motion' || panel === 'expression'"
							:panel="panel" :model-list="modelList" :current-model-id="currentModelId"
							:list-error="listError" :motions="motions" :expressions="expressions"
							@pick="pick" @motion="doMotion" @expression="l2d.playExpression($event)"
							@clear-expression="l2d.stopExpression()" />

						<DiaryPanel v-else-if="panel === 'diary'" :config="cfg" :chat-busy="chatStreaming || touchStreaming" @notify="triggerBubble($event)" @discuss="discussDiary" @radio="sendToRadio($event, '深夜电台')" />


						<!-- 记忆库 (二级菜单: 目标 / 长期记忆 / 历史总结 三份内容都收在这里) -->
						<MemoryPanel v-else-if="panel === 'memories'" :model="memoryPanel" @radio="sendToRadio($event, '深夜电台')" />

						<ChatBookmarksPanel v-else-if="panel === 'bookmarks'" @saved="favoriteCue" :candidate="bookmarkCandidate" :messages="messages" :busy="typing || touchStreaming"
							@quote="chatTools.quote = $event; jumpToBookmark($event.messageId, $event.segment)"
							@rewrite="jumpToBookmark($event.messageId); rephrase($event)"
							@jump="jumpToBookmark" @radio="sendToRadio($event, '深夜电台')">
							<template #recall="{ messageId }">
								<ReplyRecall :key="messageId" :message-id="messageId" :read="readReplyRecall" :model="memoryPanel" />
							</template>
						</ChatBookmarksPanel>
						<template v-else-if="panel === 'pomo'">
                            <PomodoroPanel :config="pomoCfg" :phase="pomo.phase" :paused="pomo.paused" :time="pomoFmt" :percent="pomoPct" :phase-text="pomoPhaseText"
                                :end-text="pomoEndText" :goal="pomo.goal || ''" :session-id="pomo.sessionId || ''" :rounds="pomo.rounds || 0" :long-every="pomo.longEvery || pomoCfg.longEvery" :cycle-enabled="pomo.phase === 'idle' ? pomoCfg.cycleEnabled : !!pomo.cycleEnabled"
                                :saved-min="pomoSummary.todayMin" :live-min="pomoLiveMin" :done="pomoSummary.todayDone" :streak="pomoSummary.streak" :ready="pomoStatsReady" :busy="pomoBusy"
                                :error="pomoError || pomoConfigError" :message="pomoMessage" :sync-text="pomoSyncText" :reminder-text="pomoReminderText" :reminder-action="pomoReminderAction"
                                :quiet-held="pomoQuietHeld" :reboot-pending="!!pomo.rebootPending" :bars="pomoWeekBars" :restore-preview="pomoRestorePreview" :confirm-stop="pomoConfirmEnd"
                                :chat-goals="chatGoalChoices" @action="pomoAction" @reminder="pomoReminderSettings" @export="pomoExport" />
                            <button v-if="pomo.goal" class="mini" @click="previewDiscussion('专注目标 · ' + pomo.goal)">聊这里</button>
                        </template>
						<PomodoroStatsPanel v-else-if="panel === 'pomoStats'" :model="pomodoroModel" @back="requestBack" />
						<SettingsPage v-if="settingsMounted" v-show="panel === 'settings'" ref="settingsPage"
                            :save-connection="saveIntroConnection" @refresh-resources="refreshResources"
							v-model:settings-tab="settingsTab" v-model:hit-debug="hitDebug"
							:cfg="cfg" :version="APP_VERSION"
							:model-ready="modelReady" :model-options="modelOptions"
							:render-scale-num="renderScaleNum"
							:native-dpr="nativeDpr" :bubble-scale-num="bubbleScaleNum"
							:bubble-width-num="bubbleWidthNum" :l2d-fps-num="l2dFpsNum"
							:bgm-state="bgmState" :bgm-pct="bgmPct"
							:float-permission-hint="floatPermissionHint" :ui-font-now="uiFontNow"
							:ui-font-hint="uiFontHint" :persona-custom="personaCustom" :persona-official="personaOfficial"
							:persona-state-text="personaStateText" :persona-msg="personaMsg"
							:persona-msg-ok="personaMsgOk" :persona-dl-busy="personaDlBusy"
							:persona-dl-msg="personaDlMsg" :persona-dl-ok="personaDlOk"
							:background-error="backgroundError" :storage-path="storagePath"
							:all-files-access="allFilesAccess" :storage-probe-msg="storageProbeMsg"
							:memory-count="nonGoalMemories.length + goals.length" :has-backup="hasBackup"
							:mem-prune-msg="memPruneMsg" :mem-prune-msg-ok="memPruneMsgOk"
							:sfx-busy="sfxBusy" :sfx-btn-text="sfxBtnText"
							:sfx-msg="sfxMsg" :sfx-msg-ok="sfxMsgOk"
							:sfx-msg-bad="sfxMsgBad" :ui-soft="uiSoft"
							:save-failed="saveFailed" :storage-ready="storageReady" @request-storage="grantStorage"
							:focus-quiet="pomoQuietHeld" :quiet="quietActive()"
							@apply-render-scale="applyRenderScale(); persistSettings()" @clear-memory="doClearMemory"
							@download-sfx="doDownloadSfx" @export-all="doExportAll"
							@import-persona="doImportPersona" @prune-memories="doPruneMemories"
							@request-all-files="doRequestAllFiles" @reset-persona="doResetPersona"
							@restore-memory="doRestoreMemory" @storage-probe="doStorageProbe"
							@intro-open="introOpen" @ambient-toggle="onAmbientToggle"
							@background-mode-change="onBackgroundModeChange" @bgm-download="onBgmDownload"
							@bgm-next="onBgmNext" @bgm-redownload="onBgmRedownload"
							@bgm-volume="onBgmVolume" @deepsea-quality-change="onDeepseaQualityChange"
							@float-render-scale="onFloatRenderScale" @mem-entry-tap="openPanel('memories')"
							@quiet-mode-change="onQuietModeChange" @quiet-toggle="onQuietToggle"
							@sfx-volume="onSfxVolume" @open-about-page="openAboutPage"
							@download-persona="doDownloadOfficialPersona" @persist-settings="persistSettings"
							@reset-float-window="resetFloatWindow"
							@retry-background="retryBackground"
							@toggle-ui-style="toggleUiStyle"
							@bgm-track-change="onBgmTrackChange" @float-toggle="onFloatToggle"
							@open-panel="openPanel" @set-ui-font="setUiFont"
							@set-l2d-fps="setL2dFps" />
						<!-- 关于 / 隐私 / 开源许可（2026-10-02 用户要求）: 复用现有 sheet 面板（入口在设置面板里），
						     四块内容缺一不可 —— 版本+上游声明 / 隐私说明 / 开源许可 / 反馈渠道。
						     许可细节与义务说明以仓库根 THIRD-PARTY.md 为准，这里只放要点 + 指向它。 -->
						<AboutPanel v-if="panel === 'about'" :version="APP_VERSION" :presence-ready="presenceReady" @open-url="openExternalUrl">
							<div v-if="presenceReady" class="presence">
								<label><input type="checkbox" v-model="cfg.presenceEnabled" @change="onPresenceToggle" /> 显示在线人数（匿名心跳）</label>
								<p>每 10 分钟发送随机安装 ID 与应用版本，用于统计人数。关闭后停止发送。</p>
								<template v-if="cfg.presenceEnabled">
									<p :class="presenceToneClass">此刻在线 {{ presenceCount }} {{ presenceToday }} · {{ presenceStatus }}</p>
									<button v-if="presenceState && !presenceState.ok" class="mini" @click="onPresenceRetry">重新获取</button>
								</template>
							</div>
						</AboutPanel>
					</div>
				</div>
			</div>
		</transition>

		<StudyRoom v-if="studyOpen" ref="studyRoom" :model="pomodoroModel" :model-id="currentModelId"
			:reader-canvas="['ARGNori', 'Nori'].includes(currentModelId) && ready && !loading ? l2d.canvas() : null"
			@reading="onStudyReading"
			@leave="leaveStudy" @panel="openStudyTimer" />
		<LookPanel ref="lookPanel" :settings="cfg" :busy="chatStreaming || touchStreaming || typing || !!radio.job || chatTools.silent"
			@glance="glanceAtPreview" />
		<SharedTextPreview @external="openExternalUrl" @radio="shareToRadio" :radio-busy="!!radio.job" :has-draft="!!draft.trim()" :blocked="studyOpen || introOn || settingsMounted" @accept="acceptSharedText" />
		<!-- 首次引导与设置页共用保存路径，第一条消息进入普通聊天。 -->
		<transition name="sheet">
			<IntroDialog ref="introDialog" v-if="introOn" v-model:step="introStep" :connection="cfg" :save-connection="saveIntroConnection"
				:storage-ready="storageReady" :all-files-access="allFilesAccess"
				@study="enterStudy" @close="introClose" @step-change="playSfx()" @open-url="openExternalUrl"
				@request-storage="grantStorage" @request-all-files="doRequestAllFiles"
				@chat="startIntroChat" @customize="target => { introClose(); openPanel(target) }" />
		</transition>

	</div>
</template>

<script setup lang="ts">
import {computed, nextTick, onBeforeUnmount, onMounted, provide, reactive, ref, watch} from "vue"
import {
	createLive2D,
	normalizeRenderScale,
} from "./services/live2d"
import {applyCanvasLayout} from "./services/live2d/stage"
import {useModelControls} from "./composables/useModelControls"
import {useChatSession} from "./composables/useChatSession"
import {useGoalCareDisplay} from "./composables/useGoalCareDisplay"
import {allowAmbientFromChat, ambientGoalFromChat} from "./services/memory/context"
import ChatBookmarksPanel from "./components/ChatBookmarksPanel.vue"
import ReplyRecall from "./components/ReplyRecall.vue"
import SharedTextPreview from "./components/SharedTextPreview.vue"
import type {ChatBookmark} from "./services/chat/bookmarks"
import {useChatNavigation} from "./composables/useChatNavigation"
import {useReplyReactions} from "./composables/useReplyReactions"
import {useDiaryScheduler} from "./composables/useDiaryScheduler"
import {useStageInteraction} from "./composables/useStageInteraction"
import {useStageRendering} from "./composables/useStageRendering"
import {useAppVisibility} from "./composables/useAppVisibility"
import {useFloatControls} from "./composables/useFloatControls"
import {useStorageAccess} from "./composables/useStorageAccess"
import TouchSettingsPage from "./components/TouchSettingsPage.vue"
import PomodoroPanel from "./components/PomodoroPanel.vue"
import PomodoroWidget from "./components/PomodoroWidget.vue"
import PomodoroStatsPanel from "./components/PomodoroStatsPanel.vue"
import {usePomodoro} from "./composables/usePomodoro"
import {
	loadSettings,
	loadChat,
	persistChat,
	flushChatPersist,
	cancelChatStream,
	type ChatMsg,
} from "./services/chat"
import {
	flushMemoryPersist,
	setDiagEnabled,
	commitGoalCare,
} from "./services/memory"
import {
	stop as stopTTS,
	setTtsErrorHandler,
	setTtsVolume,
} from "./services/tts"
import {stripInternalPromptMetadata} from "./services/chat/replyMetadata"
// 在线人数（2026-10-21）: 匿名心跳 + 纯逻辑文案；服务端见 services/presence/
import {startPresence} from "./services/presence"
import {usePresence} from "./composables/usePresence"
// 界面可选字体（2026-10-15）: system / 霞鹜文楷 / 站酷快乐体；纯逻辑在 services/ui-font.ts
import {UI_FONT_OPTIONS, applyUiFont, normalizeUiFont, type UiFontChoice} from "./services/ui-font"
import {serviceEndpoint} from "./services/serviceEndpoint"
import LookPanel from "./components/LookPanel.vue"
import RadioPage from "./components/RadioPage.vue"
import StageLivePill from "./components/StageLivePill.vue"
import {bindFloatRadio} from "./composables/useRadioPlayer"
import {useRadio} from "./composables/useRadio"
import type {Format as RadioFormat} from "./services/radio/program"
import DiaryPanel from "./components/DiaryPanel.vue"
import SettingsPage from "./components/SettingsPage.vue"
import AboutPanel from "./components/AboutPanel.vue"
import StudyRoom from "./components/StudyRoom.vue"
import {usePanelNavigation} from "./composables/usePanelNavigation"
import ReplyPreview from "./components/ReplyPreview.vue"
import CompanionMenu from "./components/CompanionMenu.vue"
import IntroDialog from "./components/IntroDialog.vue"
import ModelPanels from "./components/ModelPanels.vue"
import {usePersonaSettings} from "./composables/usePersonaSettings"
import {useAppSettings} from "./composables/useAppSettings"
import ChatPanel from "./components/ChatPanel.vue"
import {downloadsKey, useResourceDownloads} from "./composables/useResourceDownloads"
import {useAudioControls} from "./composables/useAudioControls"
import {useAudioRoute} from "./composables/useAudioRoute"
import AudioRouteNotice from "./components/AudioRouteNotice.vue"
import {useTouchEditor} from "./composables/useTouchEditor"
import {useChatLayout} from "./composables/useChatLayout"
import {useSpeechFeedback} from "./composables/useSpeechFeedback"
import {useCanvasTransform} from "./composables/useCanvasTransform"
import {useMemoryPanel} from "./composables/useMemoryPanel"
import {useVoiceSettings} from "./composables/useVoiceSettings"
import MemoryPanel from "./components/MemoryPanel.vue"
import TtsSettingsPage from "./components/TtsSettingsPage.vue"
import {pauseBgm} from "./services/bgm"
import {setSfxVolume, playSfx, setSfxHeld} from "./services/sfx"
import {setAmbientEnabled, startAmbient, stopAmbient, ambientTouch} from "./services/ambient"
import {habitRecord} from "./services/habit"
import {scheduleReturnToNeutral, cancelReturnToNeutral} from "./services/live2d/motionReturn"
import {clearPetFx} from "./services/live2d/petEffect"
import {disposePetAudio} from "./services/live2d/petAudio"
// 眨眼: 库内置的 CubismEyeBlink 被 model3.json 的空 EyeBlink 名单废掉了, 这里自己做
import {installBlink} from "./services/live2d/blink"
import {installLipSync} from "./services/live2d/lipSync"

type P = "study" | "recall" | "model" | "motion" | "expression" | "touch" | "settings" | "tts" | "diary" | "memories" | "pomo" | "pomoStats" | "about" | "bookmarks" | "radio" | ""

const l2dHost = ref<HTMLElement | null>(null)

const l2d = createLive2D()
const {
	loading, error, ready, currentModelId, motions, expressions,
	loadingMsg, modelList, listError, currentModel, pick, initializeModels, refreshModelList,
} = useModelControls({
	l2d, host: () => l2dHost.value, settings: () => cfg,
	persistSettings: () => persistSettings(),
	closePanel: () => backPanel(),
	restoreTransform: id => restoreTransform(id), relayout: () => relayout(),
	resetHeadLook: () => resetHeadLook(),
	loadTouchForModel: id => loadTouchForModel(id),
})
const panel = ref<P>("")
const {sheetBody, depth, settingsMounted, backPanel} = usePanelNavigation(panel, "")
const settingsPage = ref<InstanceType<typeof SettingsPage>>()
const introDialog = ref<InstanceType<typeof IntroDialog>>()
function requestBack() {
	if (panel.value === "memories" && sheetBody.value?.querySelector('[data-memory-unsaved="true"]') &&
		!window.confirm("放弃还没保存的记忆纠正？")) return
	if (panel.value === "touch") { leaveTouch(); return }
	if (panel.value === "tts" && !voiceSettings.canLeave()) return
	if (panel.value === "settings" && settingsPage.value?.interceptBack()) return
	const quote = panel.value === "bookmarks" && bookmarkCandidate.value
	backPanel()
	if (quote && chatOpen.value) void nextTick(() => chatPanelRef.value?.locateMessage(quote.messageId, quote.segment))
}
function leaveTouch() {
	if ((draftReady.value || touchEditingId.value) && !window.confirm("退出互动设置并放弃当前编辑？")) return
	closeTouchSettings()
}
const sheetVisible = computed(() => !!panel.value && !["touch", "tts", "radio"].includes(panel.value))
const settingsTab = ref<"basic" | "advanced">("basic")

const {
	touchBubble, aiBubble, aiBubbleSource, portraitReply, portraitReplySource, speaking,
	triggerBubble, showAiBubble, showPortraitReply, clearPortraitReplyTimer,
	schedulePortraitReplyClear, maybeSpeakPetLine, clearPetLineBubble,
	registerSpeakingHandler, bindReplyWatcher, clearReplyTimers, clearTouchBubbleTimer,
} = useSpeechFeedback({
	settings: () => cfg, typing: () => typing.value,
	chatStreaming: () => chatStreaming.value, touchStreaming: () => touchStreaming.value,
	chatOpen: () => chatOpen.value, panel: () => panel.value,
	updateTouchReplyPreview: text => { touchReplyPreview.value = text },
})
const landscapeSource = computed(() => portraitReply.value ? portraitReplySource.value : aiBubbleSource.value)
const {
	scale, offsetX, offsetY, canvasLocked, restoreTransform, clearTransformTouches,
	onModelTagDown, onModelTagMove, onModelTagSpace, onModelTagClick, cancelModelTagPress,
	onTouchStart, onTouchMove, onTouchEnd, flushTransformSave,
} = useCanvasTransform({
	modelId: currentModelId,
	inTouchSettings: () => panel.value === "touch",
	relayout: () => relayout(),
	openModelPanel: () => openPanel("model"),
})

const layoutVer = ref(0)

/**
 * 底栏图标 (2026-09-30)。取自网页版 NoriOS 底栏的 6 个图标（用户按序号点名的：你画我猜/算力/
 * 国际象棋/蛋糕对决/文件/致谢），缩到 144px 放在 `public/icons/`，作为**本机自用**素材。
 *
 * 为什么用字符串常量 + `:src`：`public/` 里的文件是原样落盘的，写成模板里的相对路径会被 Vite
 * 当成本地资源去解析（SFC 里不存在该文件 ⇒ 构建报错）。运行时按 `./icons/...` 相对文档解析，
 * WebView 走 WebViewAssetLoader（`/assets/web/index.html`）⇒ 正好命中 `assets/web/icons/`。
 */
const DOCK_ICONS = {
	study: "./icons/dock-study.svg",
	radio: "./icons/dock-radio.svg",
	diary: "./icons/dock-diary.svg",
	model: "./icons/dock-model.svg",
	touch: "./icons/dock-touch.svg",
	pomo: "./icons/dock-pomo.svg",
	settings: "./icons/dock-settings.svg",
	chat: "./icons/dock-chat.svg",
} as const

const panelTitle = (p: P) => ({study: "陪学", recall: "回忆", model: "角色形象", motion: "动作列表", expression: "表情列表", touch: "互动设置", settings: "设置", tts: "语音服务", diary: "Nori 的心情日记", memories: "记忆库", pomo: "番茄钟", pomoStats: "专注统计", about: "关于 / 隐私 / 开源许可", bookmarks: "珍藏语录"} as Record<string, string>)[p] ?? ""

/* 首次引导和设置页共用入口；沿用已读标记。 */
const studyOpen = ref(false)
const studyRoom = ref<InstanceType<typeof StudyRoom> | null>(null)
const introOn = ref(false)
const introStep = ref(-1)
const INTRO_SEEN_KEY = "intro_seen_v1"
const introOpen = (): void => { introStep.value = -1; introOn.value = true }
const introClose = (silent = false): void => {
	introOn.value = false
	try { localStorage.setItem(INTRO_SEEN_KEY, "1") } catch { /* 忽略 */ }
	if (!silent) playSfx()
}
function configureChat() {
	introStep.value = storageReady.value && allFilesAccess.value ? 1 : 0
	introOn.value = true
}
const startIntroChat = (): void => {
	introClose()
	panel.value = ""
	openPortraitHistory()
	void nextTick(() => chatPanelRef.value?.focusComposer())
}

/** External links use the native browser when available, preserving WebView state. */
const openExternalUrl = (url: string): void => {
	const nori = (window as unknown as {NoriChat?: {openExternal?: (u: string) => void}}).NoriChat
	try {
		if (nori && typeof nori.openExternal === "function") nori.openExternal(url)
		else window.open(url, "_blank")
	} catch { /* 打不开时不打断阅读或引导 */ }
	playSfx()
}

/* ---------------- 「关于 / 隐私 / 开源许可」页用到的常量（2026-10-02 用户要求） ----------------
 * 版本号：与 app/android/app/build.gradle 的 versionName 保持一致（前端随 APK 一起发版）。
 * ⚠ 别拿 web-src/package.json 的 version（脚手架留下的 0.1.0）当版本号 —— 那不是用户看到的版本。
 * 上游声明与许可清单同步自仓库根的 THIRD-PARTY.md（App 里只放要点 + 指向它）。 */
const APP_VERSION = "3.0.0"
const openAboutPage = (): void => openPanel("about")



const relayout = () => {
	applyCanvasLayout(l2d.canvas(), undefined, {
		zIndex: "1", scale: scale.value, offsetX: offsetX.value, offsetY: offsetY.value, animate: false,
	})

	layoutVer.value++
}




const touchReplyBusy = (): boolean => Boolean(typing.value || chatStreaming.value || touchStreaming.value || speaking.value)
const {
	touchAreas, selectedTouchId, touchCustomExpanded, touchEditingId, deletedTouch,
	touchEnabled, touchTesting, touchCooldownText, touchReplyPreview,
	touchDrawing, touchAdjusting, touchDraft, draftReady, drawingTarget,
	detector, configureTouchDetector, modelSize, loadTouchForModel,
	onTouchAdd, beginTouchEdit, cancelTouchEdit, previewTouchEdit, onTouchUpdate,
	onTouchRemove, undoTouchRemove, setTouchEnabled, toggleTouchTesting,
	onTouchTest, closeTouchSettings, onTouchCustomToggle, toggleTouchDraw, toggleTouchAdjust,
	resetTouchDraft, onDrawDown, onDrawMove, onDrawUp, boxStyle, clearTouchCooldown, disposeTouchDetector,
} = useTouchEditor({
	modelId: currentModelId, ready, loading, panel,
	scale, offsetX, offsetY, layoutVersion: layoutVer,
	canvas: () => l2d.canvas(),
	notify: (text, ms) => triggerBubble(text, ms),
	replyBusy: () => touchReplyBusy(),
	modelReady: () => modelReady.value,
	onTrigger: (area, type) => handleTouchTrigger(area, type),
	cancelStageInteraction: () => cancelStageInteraction(),
	closePanel: () => backPanel(),
})

const {
	touchDotHost, hitDebug, hitZoneText, petDebugText,
	onPetTouchSetting, onStagePointerDown, onStagePointerMove, onStagePointerUp,
	cancelStageInteraction, resetHeadLook, canvasView, registerStageDiagnostics, glanceAtPreview, stageCue,
} = useStageInteraction({
	l2d, settings: () => cfg, ready, expressions, panel, scale, offsetX, offsetY,
	touchEditor: () => ({
		touchDrawing, touchAdjusting, touchTesting, touchEnabled,
		detector, modelSize, onDrawDown, onDrawMove, onDrawUp,
	}),
	background: () => background,
	persistSettings: () => persistSettings(), notify: triggerBubble,
	replyBusy: touchReplyBusy, maybeSpeakPetLine: () => { if (chatTools.current !== "quiet" && !audioBlocked() && !radio.active) maybeSpeakPetLine() }, clearTransformTouches,
})




const doMotion = (group: string, i: number) => {
	void l2d.playMotionByIndex(group, i)
	// 手动从「动作列表」触发的动作同样是 Loop:true, 也会一直保持 —— 一并安排回中性
	scheduleReturnToNeutral(returnToNeutral)
}

const openPanel = (p: P) => {
	sideRailOpen.value = false
	imageMenu.value = false
	if (p === "settings" && panel.value !== p) settingsTab.value = "basic"
	if (panel.value === p) { requestBack(); return }
	if (p === "study") pomodoro.studyAction("refresh")
	// 打开设置/记忆库时: 先刷新(重读磁盘)再显示, 否则看到的是启动时的旧快照
	if (p === "settings" || p === "memories") {
		refreshMemFromDisk()
		if (p === "memories") { memSearch.value = ""; memFilter.value = "" }
	}
	if (p === "diary") scheduleDiary()
	panel.value = p
}

const rippleHost = ref<HTMLElement | null>(null)

const spawnRipple = (e: Event) => {
	const btn = (e.target as HTMLElement).closest<HTMLElement>(".ripple")
	if (!btn) return
	const rect = btn.getBoundingClientRect()
	const m = e as MouseEvent
	const span = document.createElement("span")
	const d = Math.max(rect.width, rect.height) * 2
	span.className = "ripple-el"
	span.style.width = span.style.height = `${d}px`
	span.style.left = `${m.clientX - rect.left - d / 2}px`
	span.style.top = `${m.clientY - rect.top - d / 2}px`
	btn.appendChild(span)
	setTimeout(() => span.remove(), 600)
}



const {
	chatOpen, portraitLayout, sideRailOpen, keyboardOpen, keyboardInset, imageMenu,
	toggleChat, openPortraitHistory, scrollChatBottom, followChatBottom, followingChat, onChatScroll, syncChatLayout,
	onComposerFocus, onComposerBlur, closeChatMenusOutside, bindChatViewport, unbindChatViewport,
} = useChatLayout({panel, scrollElement: () => chatPanelRef.value?.scrollElement})
const stageActions: {panel: P; label: string; icon: string}[] = [
	{panel: "study", label: "陪学", icon: DOCK_ICONS.study},
	{panel: "radio", label: "电台", icon: DOCK_ICONS.radio},
	{panel: "recall", label: "回忆", icon: DOCK_ICONS.diary},
	{panel: "settings", label: "设置", icon: DOCK_ICONS.settings},
]
const stageRoot = ref<HTMLElement | null>(null)
const goalCareDisplay = useGoalCareDisplay(stageRoot, () => studyOpen.value || !!panel.value)
watch([panel, chatOpen, portraitLayout, studyOpen], goalCareDisplay.check)
const {
	draft, typing, chatStreaming, touchStreaming, messages,
	imagePicking, pendingImage, imagePreviews, pendingQueue,
	chooseImage, onInputEnter, send, stopGenerate, handleTouchTrigger, pokeNori, bindQueueWatcher,
	cancelQueued, recallContinuation, diaryReference, discussion, attachDiscussion, resumeMemoryJobs, readReplyRecall,
	chatTools, rephrase, retryQueued, historyFailure, saveReplies,
} = useChatSession({
	allowReplySpeech: () => !radio.active && !audioBlocked(),
	goalCareDisplay,
	settings: () => cfg, modelReady: () => modelReady.value,
	panel, chatOpen, imageMenu, speaking, portraitReply, touchReplyPreview,
	openSettings: configureChat,
	triggerBubble, showPortraitReply, showAiBubble, scrollChatBottom, followChatBottom,
	pomoPhase: () => pomo.value.phase, pomoPhaseText: () => pomoPhaseText.value,
	pomoSummary: () => pomoSummary.value, celebrated: () => pomoStats.celebrated,
	focusHintFresh: () => focusHintFresh(), markFocusHinted: () => markFocusHinted(),
	markCelebrated: key => markCelebrated(key),
	playMarkerEmotion: text => playMarkerEmotion(text), playMarkerMotion: text => playMarkerMotion(text),
	triggerEmotion: text => triggerEmotion(text), pickMotionByKeyword: text => pickMotionByKeyword(text),
	memoryFeedback: (purpose, results) => {
		const text = (purpose === "goal" ? "已记下目标的结果：" : "记住了：") + results.join("、")
		triggerBubble(text.length > 40 ? text.slice(0, 40) + "…" : text, 3500)
	},
	maybeAutoTuneExamples: () => maybeAutoTuneExamples(), refreshMemView: () => refreshMemView(),
})

watch(typing, busy => { if (busy && !studyOpen.value && !panel.value) stageCue("send") })
watch(panel, page => { if (page === "diary" && !studyOpen.value) stageCue("diary") })
function favoriteCue() {
	if (!studyOpen.value && !typing.value && !touchStreaming.value && Math.random() < .55 && stageCue("favorite")) {
		playMarkerEmotion("开心")
		scheduleReturnToNeutral(returnToNeutral)
	}
}
registerStageDiagnostics()
// 眨眼: 装上"库 update() 之前"的钩子 (由 beforeUpdate 调度器统一分发)
installBlink()
/* 口型：默认关闭。开启后只以播放器状态作为活动闸门；真实振幅可用时按 RMS 开口，振幅缺失或超时则安全收口。
   惰性读取: 每帧现取 speaking.value, 所以注册一次就够, 不用管 model 重挂。 */
installLipSync(() =>
	cfg.lipSyncEnabled
	&& (speaking.value || (window as unknown as {__noriLipForce?: boolean}).__noriLipForce === true),
)
const {
	dataseaCanvas, deepseaCanvas, visibleBackground, backgroundError, footlight,
	background, renderScaleNum, nativeDpr, l2dFpsNum,
	bindFootlightSampling, applyRenderScale, applyL2dFps, setL2dFps,
	onBackgroundModeChange, onDeepseaQualityChange, retryBackground, setStageRenderPaused, setStageDisplay,
} = useStageRendering({
	l2d, ready, loading, layoutVersion: layoutVer,
	canvasView: () => canvasView(), settings: () => cfg,
	persistSettings: () => persistSettings(),
})
bindFootlightSampling()
const chatPanelRef = ref<InstanceType<typeof ChatPanel> | null>(null)
const lookPanel = ref<InstanceType<typeof LookPanel>>()
const usageNotice = () => {
	const now = new Date()
	const month = now.getFullYear() + "-" + now.getMonth()
	if (sessionStorage.getItem("nori.usage.notice") === month) return
	triggerBubble("本月已达到用量提醒次数，可在设置中查看", 4000)
	sessionStorage.setItem("nori.usage.notice", month)
}
onMounted(() => window.addEventListener("nori-usage-limit", usageNotice))
onBeforeUnmount(() => window.removeEventListener("nori-usage-limit", usageNotice))
const acceptSharedText = (text: string) => {
	draft.value = draft.value.trim() ? draft.value + "\n\n" + text : text
	panel.value = ""
	openPortraitHistory()
}
const previewDiscussion = (text: string) => {
	if (!attachDiscussion(text)) return
	if (panel.value === "radio") returning.value = true
	panel.value = ""
	openPortraitHistory()
}
const shareToRadio = (text: string) => {
	sendToRadio({title: "聊这一条", summary: "用户分享的文字（链接未读取）\n" + text.slice(0, 1800)}, "深夜电台")
}
const bookmarkCandidate = ref<ChatBookmark | null>(null)
const openBookmarks = (candidate: ChatBookmark | null) => {
	bookmarkCandidate.value = candidate
	openPanel("bookmarks")
}
const jumpToBookmark = async (id: string, segment?: number) => {
	panel.value = ""
	openPortraitHistory()
	await nextTick()
	chatPanelRef.value?.locateMessage(id, segment)
}
const modelOptions = ref<string[]>([])

const {cfg, saveFailed, hydrateSettings, persistSettings, saveChatConnection, saveVoiceConnection} = useAppSettings({
	nativeDpr: () => nativeDpr.value,
	pomo: () => pomoCfg,
})

/* ---------------- 在线人数（2026-10-21，匿名心跳） ----------------
 * 逻辑全在 services/presence.ts（可单测）；这里只做数据绑定、设置开关和生命周期接线。
 * 未部署计数服务（PRESENCE_URL 为空）时整块 UI 不出现，也不发请求。 */
const {
	presenceState, presenceReady, presenceCount, presenceToday, presenceStatus, presenceToneClass, ensurePresenceWiring, onPresenceToggle, onPresenceRetry, disposePresence
} = usePresence({enabled: () => cfg.presenceEnabled, version: APP_VERSION, persistSettings: () => persistSettings()})

const chatFontPX = computed(() => `${14 * (Number(cfg.bubbleScale) || 1)}px`)

const bubbleScaleNum = computed(() => Number(cfg.bubbleScale) || 1)

const bubbleWidthNum = computed(() => Number(cfg.bubbleWidth) || 82)


const curModelName = computed(() => cfg.model || "未连接聊天服务")

const {
	storageReady, storagePath, storageProbeMsg, allFilesAccess,
	doRequestAllFiles, doStorageProbe, grantStorage, refreshStorage, initializeStorage,
} = useStorageAccess({
	notify: triggerBubble,
	scheduleDiary: () => scheduleDiary(),
	refreshPomodoroStorage: () => refreshPomodoroStorage(),
})
/**
 * 外观风格: "soft" = 只保留**色板**的柔和风（**2026-10-01 起默认** —— 用户定稿「默认 UI 改成柔和」）;
 *            "pixel" = 网页版像素风（硬边/直角/斜纹），不再作为默认，但保留为可切换项做 A/B。
 *
 * 为什么还留着开关: 两种风格的取舍要在**真机上看**，一个包里带两套样式，用 `?ui=soft` / `?ui=pixel`
 * 或设置页按钮即可切换，不必来回刷两次固件。用户手动切过的记在 localStorage（`ui_style`）里，
 * 所以"改默认值"只影响没选过的人。只影响 class，不参与任何业务逻辑。
 */
const uiSoft = ref(true)
try {
	const q = new URLSearchParams(location.search).get("ui")
	const saved = localStorage.getItem("ui_style")
	if (q === "soft" || q === "tide" || q === "pixel") uiSoft.value = q === "soft"
	else if (saved === "soft") uiSoft.value = true
	else if (saved === "tide" || saved === "pixel") uiSoft.value = false
} catch { /* 忽略 */ }
const toggleUiStyle = (): void => {
	uiSoft.value = !uiSoft.value
	try { localStorage.setItem("ui_style", uiSoft.value ? "soft" : "tide") } catch { /* 忽略 */ }
	playSfx()
	triggerBubble(uiSoft.value ? "外观：柔和雾面" : "外观：潮汐玻璃", 2200)
}

/* ---------------- 界面字体（2026-10-15 用户要求） ----------------
 * 三个选项：系统默认 / 霞鹜文楷 / 站酷快乐体。后两个是随包的 OFL 子集（见 ui-fonts.less）。
 * 这里只管"当前选哪个 + 写进设置"；落 DOM 与字体栈由 services/ui-font.ts + ui-fonts.less 负责。 */
const uiFontNow = computed<UiFontChoice>(() => normalizeUiFont(cfg.uiFont))
const uiFontHint = computed<string>(() => UI_FONT_OPTIONS.find(o => o.value === uiFontNow.value)?.hint ?? "")
const setUiFont = (v: UiFontChoice): void => {
	if (uiFontNow.value === v) return
	cfg.uiFont = applyUiFont(v)
	persistSettings()
	playSfx()
	const label = UI_FONT_OPTIONS.find(o => o.value === v)?.label ?? v
	triggerBubble(`界面字体：${label}`, 2200)
}
/* ---------------- 自定义人设（2026-10-01 用户要求）----------------
 * 用户导入自己的提示词替代内置 `nori-prompt.md`; 内容存在本机 `persona.md`（见 services/chat）。
 * 这里只管**设置面板顶部那行的显示与两个按钮**; 真正取用哪份人设是 chat 里的 personaPrompt()。
 * ⚠ `personaName` 只在内存里（文件名不落盘）—— 重开 App 后只知道「有自定义」, 不知道原来叫什么。 */
const {
	downloadMissingPersona, personaName, personaCustom, personaChars, personaMsg, personaMsgOk, personaOfficial, personaDlMsg, personaDlOk, personaDlBusy, personaStateText, refreshPersonaState, doImportPersona, doResetPersona, doDownloadOfficialPersona
} = usePersonaSettings({notify: triggerBubble})

const modelReady = computed(() => !!cfg.apiKey.trim() && !!cfg.model)
const saveIntroConnection = (connection: Pick<typeof cfg, "baseUrl" | "apiKey" | "model">, models: string[]): string => {
	if (!serviceEndpoint(connection.baseUrl)) return "请填写有效的 HTTPS 地址"
	const changedProvider = connection.baseUrl !== cfg.baseUrl || connection.apiKey !== cfg.apiKey
	const result = saveChatConnection(connection)
	if (result === "ok") {
		if (changedProvider || models.length) modelOptions.value = models
	}
	return result
}
bindQueueWatcher()


/* ---------------- 记忆系统 UI 状态 ---------------- */
/* P5 起"近端保留多少条/这次能裁多少条"由记忆服务决定 (RAW_WINDOW 与 safeTrimDrop),
   界面不再自己写死 20 —— 之前界面与记忆层各存一份窗口大小, 是"裁剪把没总结的消息删掉"
   这类 bug 的温床。 */
const memory = useMemoryPanel({
	cfg, messages,
	persistSettings: () => persistSettings(),
	notify: triggerBubble,
})
const memoryPanel = reactive(memory)
const {
	health, nonGoalMemories, goals, memSearch, memFilter, refreshMemView, refreshMemFromDisk, maybeAutoTuneExamples,
	hasBackup, doClearMemory, doRestoreMemory, doExportAll, doPruneMemories, memPruneMsg, memPruneMsgOk,
} = memory

/* ---------------- 日记：空闲时最多补一篇，聊天开始即停止 ---------------- */
const discussDiary = (date: string): void => {
	if (diaryReference.value !== date && (draft.value.trim() || pendingImage.value) &&
		!window.confirm("把这篇日记附到当前草稿？现有输入会保留。")) return
	diaryReference.value = date
	panel.value = ""
	openPortraitHistory()
}
const radio = reactive(useRadio(
	() => cfg, () => chatStreaming.value || touchStreaming.value || speaking.value,
	() => quietActive() || pomoQuietHeld.value || audioBlocked(),
	() => chatTools.silent,
))
bindFloatRadio(radio, () => cfg.floatEnabled)
const stageTodClass = computed(() => {
	const h = new Date().getHours()
	return h >= 5 && h < 11 ? "tod-morning" : h >= 11 && h < 18 ? "tod-afternoon" : h >= 18 && h < 22 ? "tod-twilight" : "tod-night"
})
const sendToRadio = (payload: {title: string; summary: string; messageId?: string}, preferredFormat?: RadioFormat) => {
	if (!radio.job) sourceChat.value = payload.messageId ?? ""
	radio.seedEpisode(payload.title, payload.summary, preferredFormat)
	if (panel.value !== "radio") openPanel("radio")
}
const {sourceChat, returning, jumpFromRadio} = useChatNavigation({
	tools: chatTools, imageMenu, sideRail: sideRailOpen, chatOpen, panel,
	closePanel: requestBack, jump: jumpToBookmark,
	seedRadio: source => sendToRadio(source, "深夜电台"), openRadio: () => openPanel("radio"), notify: triggerBubble,
})
provide("noriTransferBusy", () => !!radio.job || radio.active || chatStreaming.value || touchStreaming.value || typing.value || speaking.value ||
	pendingQueue.value.length > 0 || !!discussion.value || !!diaryReference.value || !!chatTools.quote || !!historyFailure.value || !!draft.value.trim() || !!pendingImage.value)
onMounted(radio.load)
const {stopAutoDiary, scheduleDiary, bindDiaryWatcher} = useDiaryScheduler({
	settings: () => cfg, chatStreaming, touchStreaming,
})
bindDiaryWatcher()
onMounted(scheduleDiary)
onBeforeUnmount(stopAutoDiary)

/* ---------------- Fish Audio 流式 TTS UI 状态 ---------------- */
bindReplyWatcher()
const voiceSettings = reactive(useVoiceSettings({cfg, persistSettings, saveVoiceConnection}))
watch(panel, page => { if (page === "tts") voiceSettings.beginEdit() }, {flush: "sync"})

/** 滑块实时调整"应用内朗读音量" (只影响本 App 播放, 不动系统音量; 松手时 change 事件落盘) */
const applyTtsVolume = () => setTtsVolume(Number(cfg.ttsVolume))

/* ---------------- 背景音乐 ---------------- */
const {
	bgmState, bgmPct, bgmQuietHold, bgmPlaying, holdMusic, musicNeedsResume,
	bgmQuickTrack, bgmQuickActionLabel, bgmQuickStatus, bgmCanSkip, holdMusicAfterStudy,
	onBgmQuickToggle, onBgmTrackChange, onBgmVolume,
	onBgmNext, onBgmDownload, onBgmRedownload, onSfxVolume, downloadMissingAudio,
	sfxMsg, sfxMsgOk, sfxMsgBad, sfxBusy, sfxBtnText, doDownloadSfx,
	onAmbientToggle, quietActive, ambientAllowed, bgmHeld, applyQuiet, onQuietModeChange, onQuietToggle,
	registerBgmErrorHandler, registerBgmStateHandler, restoreBgm, initializeSfxControls, startQuietTimer, disposeAudioControls,
} = useAudioControls({
	cfg, persistSettings, notify: triggerBubble,
	pomoFocusMuted: () => pomoFocusMuteOn.value,
	studyOpen: () => studyOpen.value,
	silent: () => chatTools.silent,
	interrupted: () => audioInterrupted.value,
	resumeAudio: () => resumeAudio(),
	radioActive: () => radio.active,
	pauseRadio: radio.pause,
	cancelPomoSulk: () => pomoSulkCancelByUser(),
})

const {interrupted: audioInterrupted, blocked: audioBlocked, resume: resumeAudio} = useAudioRoute({
	audible: () => speaking.value || radio.state === "playing" || bgmPlaying.value,
	silent: () => chatTools.silent,
	studyOpen: () => studyOpen.value,
	pending: () => radio.active || radio.comment.writing || cfg.bgmEnabled || chatStreaming.value || touchStreaming.value || voiceSettings.ttsTesting,
	hold: () => {
		holdMusic()
		setSfxHeld(true)
		disposePetAudio()
		radio.comment.stop()
		radio.pause()
		if (chatTools.silent) radio.cancel()
	},
	apply: () => { setSfxHeld(audioBlocked()); applyQuiet() },
})

watch(() => radio.active, () => { if (!document.hidden && !window.__noriAppPaused) applyQuiet() }, {flush: "sync"})
watch(speaking, value => { if (value && radio.active) radio.pause() })

/** 底部 dock 按键音 (按到按钮上才响, 点空白处不响); 安静模式也保留按键音 */
const onDockPress = (e: PointerEvent): void => {
	if ((e.target as HTMLElement)?.closest?.(".fab:not(.study-entry), .side-action:not(.study-entry)")) playSfx()
}
/* ---------------- 番茄钟 ----------------
 * 计时本体在原生 PomodoroEngine (进程存活即准点触发, 完成发系统通知);
 * 这里是遥控器 + 悬浮窗视图 + 联动: 播报(sfx/TTS)/每日统计(pomo.json)/结束后静音/ambient 抑制。
 * 时长以原生单调时钟快照为准；页面只展示，旧桥兼容 epoch 时间戳。 */
const pomodoro = usePomodoro({
	studyOpen: () => studyOpen.value,
	cfg,
	panel,
	showPanel: value => { if (!studyOpen.value) panel.value = value },
	persistSettings,
	applyQuiet: () => applyQuiet(),
})
const pomodoroModel = reactive(pomodoro)
const {
	pomo, pomoCfg, pomoWidgetOn, pomoFocusMuteOn, openFocusFromChat, chatGoalChoices,
	pomoStats, pomoStatsReady, pomoError, pomoConfigError, pomoMessage,
	pomoBusy, pomoQuietHeld, pomoRestorePreview, pomoConfirmEnd,
	pomoFmt, pomoPct, pomoPhaseText, pomoEndText, pomoLiveMin,
	pomoSummary, pomoWeekBars, pomoSyncText, pomoReminderAction, pomoReminderText,
	pomoReminderSettings, pomoExport, pomoAction, pomoUpdateDisplay, pomoRefreshDate,
	pomoSulkCancelByUser, focusHintFresh, markFocusHinted, markCelebrated,
	initializePomodoro, mountPomodoro, refreshPomodoroStorage, disposePomodoro,
} = pomodoro
initializePomodoro()

registerSpeakingHandler()
const {playMarkerEmotion, playMarkerMotion, returnToNeutral, pickMotionByKeyword, triggerEmotion} =
	useReplyReactions({l2d, ready, motions, expressions})

/** E2E/实机诊断探针: 聊天与记忆管线的最小状态快照 (纯读, 不建连接)。
 *  排查"发完消息后记忆/目标判定没动静"这类问题时, 控制台敲 `__noriDiagChat()` 就能看到
 *  到底是①没配 Key ②消息没发出去 ③回复为空 还是 ④提取被开关关掉了。 */
;(window as unknown as {__noriDiagChat?: () => unknown}).__noriDiagChat = () => ({
	hasKey: !!cfg.apiKey.trim(),
	model: cfg.model,
	baseUrl: cfg.baseUrl,
	memoryLlmExtract: !!cfg.memoryLlmExtract,
	chatOpen: chatOpen.value,
	typing: typing.value,
	chatStreaming: chatStreaming.value,
	msgCount: messages.value.length,
	lastRoles: messages.value.slice(-4).map(m => `${m.role}:${String(m.content).slice(0, 20)}`),
	hasStreamBridge: typeof (window as unknown as {NoriChat?: {chatStream?: unknown}}).NoriChat?.chatStream === "function",
})

const refreshResources = (kind: string) => {
	if (kind === "model") void initializeModels()
	if (kind === "sfx") initializeSfxControls()
	if (kind === "bgm" && !document.hidden && !window.__noriAppPaused && bgmState.value !== "downloading") {
		applyQuiet()
		restoreBgm()
	}
}
provide(downloadsKey, useResourceDownloads({
	downloadMissingAudio, downloadMissingPersona,
	refresh: kind => {
		if (kind === "model" && (ready.value || loading.value)) void refreshModelList()
		else refreshResources(kind)
	},
}))
/* ---------------- 悬浮窗 ---------------- */
const {
	floatPermission, floatPermissionHint, refreshFloatPermission,
	onFloatToggle, resetFloatWindow, onFloatRenderScale,
} = useFloatControls({
	settings: () => cfg, nativeDpr: () => nativeDpr.value,
	persistSettings, notify: triggerBubble,
})

// 音色选择后自动保存 (防抖, 避免手滑连续切换时频繁写文件)
let voiceSaveTimer: ReturnType<typeof setTimeout> | null = null
const saveVoicesDebounced = () => {
	if (voiceSaveTimer) clearTimeout(voiceSaveTimer)
	voiceSaveTimer = setTimeout(() => {
		voiceSaveTimer = null
		persistSettings()
	}, 600)
}
// Fish 的音色
watch(() => cfg.ttsReferenceId, saveVoicesDebounced)
// 千问的模型与音色 —— 与上面同一套防抖写法。
// 不用 @change 的原因: 用户打完字直接关面板时 input 不会失焦, change 根本不触发, 改动就丢了;
// watch 在最后一次输入后 600ms 落盘, 不依赖失焦。
watch([() => cfg.cosyModel, () => cfg.cosyVoice], saveVoicesDebounced)

const onResize = () => {
	syncChatLayout()
	relayout()
	background.resize(renderScaleNum.value)
}

const {renderPause, onNativeVisibility, onVisibility} = useAppVisibility({
	pauseRadio: radio.pause,
	version: APP_VERSION, settings: () => cfg,
	setStageRenderPaused,
	refreshFloatPermission, refreshStorage, cancelStageInteraction, stopAutoDiary,
	pomoUpdateDisplay, pomoRefreshDate,
	memoryHasPersistError: () => !!health.value.lastPersistError,
	refreshMemFromDisk: () => { refreshMemFromDisk(); resumeMemoryJobs() }, bgmHeld, chatStreaming, touchStreaming, messages,
})

// 进出房间只影响舞台和声音。计时由原生持有，离开不会隐式操控计时。
const onStudyReading = (active: boolean) => {
	if (!studyOpen.value) return
	if (active) {
		resetHeadLook()
		l2d.resetLook()
		cancelReturnToNeutral()
		returnToNeutral()
	}
	setStageDisplay(active ? "reading" : "still")
}
function joinRoom(five: boolean) {
	if (five) {
		pomodoro.studyAction("refresh")
		if (!pomodoro.studyReady.value || pomo.value.phase !== "idle") {
			openPanel("pomo")
			pomoMessage.value = pomodoro.studyMessage.value || "已有计时，已显示当前会话。"
			return
		}
		pomodoro.studyAction("start", pomo.value)
		if (!pomo.value.study) {
			openPanel("pomo")
			pomoMessage.value = pomodoro.studyMessage.value || "未能开始，请核对计时。"
			return
		}
	}
	enterStudy()
}
const enterStudy = () => {
	if (studyOpen.value) return
	studyOpen.value = true
	if (introOn.value) introClose(true)
	sideRailOpen.value = false
	imageMenu.value = false
	cancelStageInteraction()
	setStageDisplay("still")
	setSfxHeld(true)
	disposePetAudio()
	holdMusicAfterStudy.value = !!cfg.bgmEnabled
	applyQuiet()
	radio.pause()
	stopTTS()
}
const leaveStudy = () => {
	studyOpen.value = false
	setSfxHeld(audioBlocked())
	ambientTouch()
	applyQuiet()
	renderPause.setHidden(document.hidden)
	setStageDisplay("stage")
}
const openStudyTimer = () => {
	leaveStudy()
	panel.value = "pomo"
}
const handleStudyBack = () => {
	if (introOn.value) { introDialog.value?.back(); return true }
	if (!studyOpen.value) return !!chatPanelRef.value?.backMenu()
	studyRoom.value?.back()
	return true
}
onMounted(async () => {
	window.__noriStudyBack = handleStudyBack
	window.addEventListener("resize", onResize)
	bindChatViewport()

	document.addEventListener("pointerdown", onStagePointerDown)
	document.addEventListener("pointermove", onStagePointerMove)
	document.addEventListener("pointerup", onStagePointerUp)
	document.addEventListener("pointercancel", onStagePointerUp)
	document.addEventListener("lostpointercapture", onStagePointerUp)
	window.addEventListener("blur", cancelStageInteraction)

	window.addEventListener("focus", refreshStorage)
	window.addEventListener("nori-app-pause", onNativeVisibility)
	window.addEventListener("nori-app-resume", onNativeVisibility)
	document.addEventListener("visibilitychange", onVisibility)
	// TTS 合成失败提示 (不打断对话)
	setTtsErrorHandler((msg) => triggerBubble(`语音合成失败：${msg}`))
	// BGM 加载失败提示
	registerBgmErrorHandler()


	hydrateSettings(loadSettings())
	setSfxHeld(audioBlocked())
	setSfxVolume(Number(cfg.sfxVolume))
	background.setQuality(cfg.deepseaQuality)
	applyUiFont(cfg.uiFont)
	setDiagEnabled(cfg.memoryDiagnostics)
	// 同步原生悬浮窗开关标记 (退出判断用, 不依赖 settings.json 读写时序)
	try { window.NoriChat?.setFloatEnabled?.(!!cfg.floatEnabled) } catch { /* 忽略 */ }
	refreshFloatPermission()
	// 在线人数（2026-10-21）: 只有配置了计数服务才接线/发心跳；未配置时零请求
	ensurePresenceWiring()
	if (presenceReady.value && cfg.presenceEnabled) startPresence(APP_VERSION)
	// 应用内朗读音量 (按设置初始化; 之后滑块可实时调整)
	setTtsVolume(Number(cfg.ttsVolume))
	// 背景音乐: 注册资源状态回调后恢复播放 (缺失时自动下载; 自动播放被拦时服务内挂手势重试)
	registerBgmStateHandler()
	// 安静模式自愈必须在 syncBgm **之前**: 若上次专注期间被杀, settings.json 里残留
	// manual+on, 而 syncBgm 会照着它**起播** —— 随后 applyQuiet 才把它挂起, 结果是
	// "先响半秒再静音"。先还原成进专注前的配置, syncBgm 一开始就不会播。
	// (自动模式的重估放在后面, 每分钟一次, 跨过 23:00/8:00 边界即时切换)
	mountPomodoro()
	applyQuiet()
	restoreBgm()
	// 音效文件: 注册下载结果回调 + **首次进入读一次状态** (没下载时设置里显示「未下载」,
	// 按键音静默不播 —— 判断在 services/sfx.ts 里, 每次播之前现问一次原生)
	initializeSfxControls()
	// 初始化所选背景；可见性由原生和网页生命周期共同控制。
	habitRecord("open")
	background.setMode(cfg.backgroundMode)
	renderPause.setNativePaused(window.__noriAppPaused === true)
	// Background initialization may have started after an earlier native pause event.
	setStageRenderPaused(renderPause.setHidden(document.hidden))
	// Ambient 主动搭话: 安静几分钟后轻轻说一句 (语料本地, 零 token)
	startAmbient({
		speak: async (line) => {
			if (!chatTools.ambient() || studyOpen.value || chatOpen.value || panel.value || document.hidden || window.__noriAppPaused) return false
			showAiBubble(line)
			await nextTick()
			const bubble = document.querySelector(portraitLayout.value ? ".portrait-reply" : ".ai-bubble")
			return !studyOpen.value && !chatOpen.value && !panel.value && !document.hidden && !window.__noriAppPaused &&
				aiBubble.value === line && !!bubble?.getClientRects().length
		},
		goalLine: () => {
			const goal = ambientGoalFromChat()
			return goal ? {line: goal.line, onShown: () => commitGoalCare(goal)} : null
		},
		idleAllowed: () =>
			!studyOpen.value && panel.value === "" && !chatOpen.value && !chatStreaming.value && !touchStreaming.value && !typing.value &&
			chatTools.ambient() && !keyboardOpen.value && !pendingImage.value && !discussion.value && !diaryReference.value && allowAmbientFromChat(),
	})
	startQuietTimer()
	window.__noriRenderScale = normalizeRenderScale(renderScaleNum.value, 1)
	// 设置加载后同步背景分辨率。
	background.resize(renderScaleNum.value)
	// 启动即应用帧率档位 (设置加载完成后才有效; l2d 的 installFrameCap 已给默认档)
	applyL2dFps()
	initializeStorage()

	if (!localStorage.getItem(INTRO_SEEN_KEY) && (!storageReady.value || !modelReady.value)) {
		setTimeout(() => {
			if (!studyOpen.value && !localStorage.getItem(INTRO_SEEN_KEY) && !introOn.value && !panel.value && !chatOpen.value && !draft.value) introOpen()
		}, 1600)
	}
	const loadedChat = loadChat()
	const cleanedChat = loadedChat.map((m) => {
		if (m.role !== "assistant") return m
		const content = stripInternalPromptMetadata(m.content)
		return content === m.content ? m : {...m, content}
	}).filter((m) => m.role === "system" || m.content.trim() || m.parts?.length)
	messages.value = cleanedChat
	resumeMemoryJobs()
	if (cleanedChat.length !== loadedChat.length || cleanedChat.some((m, i) => m !== loadedChat[i])) persistChat(cleanedChat)
	refreshMemView()
	window.dispatchEvent(new Event("nori-diary-updated"))
	// 自定义人设的那行状态 (有导入过就显示「自定义 · N 字」, 否则内置)
	refreshPersonaState()

	await initializeModels()
})

onBeforeUnmount(async () => {
	delete window.__noriStudyBack
	setSfxHeld(false)
	radio.cancel(); radio.pause()
	cancelModelTagPress()
	flushTransformSave()
	window.removeEventListener("resize", onResize)
	unbindChatViewport()
	clearReplyTimers()
	document.removeEventListener("pointerdown", onStagePointerDown)
	document.removeEventListener("pointermove", onStagePointerMove)
	document.removeEventListener("pointerup", onStagePointerUp)
	document.removeEventListener("pointercancel", onStagePointerUp)
	document.removeEventListener("lostpointercapture", onStagePointerUp)
	window.removeEventListener("blur", cancelStageInteraction)
	window.removeEventListener("focus", refreshStorage)
	window.removeEventListener("nori-app-pause", onNativeVisibility)
	window.removeEventListener("nori-app-resume", onNativeVisibility)
	document.removeEventListener("visibilitychange", onVisibility)
	// 在线人数（2026-10-21）: 停心跳 + 清 60s 刷新计时器
	disposePresence()
	clearTouchBubbleTimer()
	clearTouchCooldown()
	if (voiceSaveTimer) clearTimeout(voiceSaveTimer)
	// 页面销毁前: 落盘防抖中的聊天记录, 避免丢最后一条
	flushChatPersist()
	background.destroy()
	// 页面销毁前: 记忆/总结的防抖写盘也立即落盘 (防丢最后改动)
	await flushMemoryPersist()
	// 悬浮窗的启动由 MainActivity 生命周期统一处理，页面卸载不重复拉起。
	// 页面销毁前停止朗读 / 流式聊天 / 背景音乐
	stopTTS()
	cancelChatStream()
	pauseBgm()
	stopAmbient()
	disposeAudioControls()
	disposePomodoro()
	setTtsErrorHandler(null)
	disposeTouchDetector()
	cancelReturnToNeutral()
	clearPetFx()
	// 合成音的噪声源是 loop 的: 不显式停掉, 退出页面后它还会占着音频焦点
	disposePetAudio()
	await l2d.destroy()
})
</script>

<style lang="less" scoped src="./assets/style/app-shell.less"></style>
