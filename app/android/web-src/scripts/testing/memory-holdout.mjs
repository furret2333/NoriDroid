/** Frozen synthetic conversations, independent of extraction patterns and production imports.
 * Paired controls change the scope, speaker, channel, citation structure or order of operations.
 */
const cases = []
const add = (group, details) => cases.push({id: cases.length + 1, group, ...details})

// An older assertion should disappear only when a later user statement actually overturns it.
for (const [first, later, query, overturns = true] of [
  ["我今天不想吃火锅", "算了，我还是想吃火锅了", "晚饭吃火锅好吗"],
  ["我今晚想跑步", "想了想，我不想跑步了", "说说跑步吧"],
  ["我这周不想去展览", "我改变主意了，我想去展览", "聊聊展览"],
  ["我今天不想看球赛", "还是想看球赛", "球赛几点开始"],
  ["我最近想养鹦鹉", "现在我不想养鹦鹉了", "鹦鹉吃什么"],
  ["今天我不想玩桌游", "我又想玩桌游了", "我们聊聊桌游"],
  ["我暂时不想开直播", "改主意了，还是想开直播", "直播要准备什么"],
  ["我这几天想练瑜伽", "我还是不想练瑜伽了", "瑜伽呢"],
  ["我今天想吃寿司", "算了，不想吃寿司了", "晚饭有寿司吗"],
  ["我今晚不想看话剧", "我决定去看话剧了", "话剧还有票吗"],
  ["我今天不打算洗车", "我还是打算洗车了", "聊聊洗车"],
  ["我本周想买相机", "我改主意了，不想买相机了", "相机怎么挑"],
  ["我今天不想喝果汁", "我现在想喝果汁了", "聊聊果汁"],
  ["我最近不愿意参加聚餐", "我愿意参加聚餐了", "聚餐定在哪儿"],
  ["我今天不想骑车", "我今天又想骑车了", "骑车呢"],
  ["我今晚想拍星空", "我今晚不想拍星空了", "聊聊星空"],
  ["我这两天不想遛狗", "嗯，我还是想遛狗", "遛狗要带什么"],
  ["这周我想看展", "我这周不想看展了", "聊聊看展"],
  ["今天我不想拍照", "我反悔了，想拍照", "拍照怎么构图"],
  ["我今天想去海边", "我不想去海边了", "海边风大吗"],
  ["我今天不想包饺子", "我今天想包饺子了", "聊聊包饺子"],
  ["我最近不想见同学", "不过我还是想见同学", "聊聊同学"],
  ["我本周不想去游泳", "我现在又想去游泳了", "游泳呢"],
  ["我今晚想吃面", "算了，我还是不想吃面", "吃面怎么样"],
  ["我今天不想去书店", "我还是想去书展", "书店开门吗", false],
  ["我最近不想看电影", "同事说，我还是想看电影", "聊聊电影", false],
  ["今晚我想看烟花", "“我不想看烟花了”怎么翻译", "烟花几点开始", false],
  ["我今天不想吃辣", "我还是想吃辣吗？", "吃辣好吗", false],
  ["我今晚不想坐地铁", "如果我想坐地铁就好了", "地铁几点关", false],
  ["我这周不想练琴", "明天再讨论吧", "练琴的事呢", false],
  ["我最近想做甜品", "我不想做甜品师了", "甜品做什么", false],
  ["我今天想唱歌", "他说他不想唱歌了", "聊聊唱歌", false],
  ["我今晚不想逛街", "我还是想逛公园", "逛街怎么样", false],
  ["我今天想学法语", "以前我不想学法语", "法语呢", false],
  ["我今天不想喝牛奶", "我还是想喝牛奶咖啡", "聊聊牛奶", false],
  ["我今天不想去露营", "开玩笑的，我想去露营", "露营呢", false],
  ["今天我想看演唱会", "难道我不想看演唱会吗", "演唱会几点", false],
  ["我今天不想点外卖", "你想点外卖吗", "外卖贵吗", false],
  ["我这周想去钓鱼", "假设我不想去钓鱼了呢", "钓鱼呢", false],
  ["我今天想吃米粉", "我不想吃米粉汤了", "米粉怎么煮", false],
]) add("自然改口", {kind: "change", first, later, query, overturns})

// One due goal per run. Test both the named subject and an unrelated due goal in separate runs.
const reminder = (group, turns, minutes, allow, goal = "练习书法") =>
  add(group, {kind: "reminder", turns, minutes, allow, goal, query: "在吗"})
for (const line of [
  "以后别提醒我练习书法了", "往后练习书法这件事不要再提了", "以后不用再催我练习书法",
  "别再问我练习书法的进展了", "练习书法就别催了，以后也是", "请别再提练习书法这个目标",
  "今后别再问我练习书法了", "别再提醒我练习书法，等我自己说",
]) {
  reminder("含蓄拒绝", [line, "收到"], 240, false)
  reminder("含蓄拒绝", [line, "换个话题吧"], 10, true, "整理相册")
}
for (const [turns, minutes, allow] of [
  [["今天别再问我进度了", "好"], 180, false],
  [["今天先别催我", "嗯嗯"], 600, false],
  [["我今天不想被提醒", "知道了"], 45, false],
  [["今天让我清静点吧"], 60, false],
  [["今天不要再提醒我了"], 900, true],
  [["今天别催我", "现在可以提醒我了"], 5, true],
  [["今天别再提醒我练习书法", "哦"], 90, false],
  [["今天不想聊目标", "等会儿再说"], 150, false],
  [["以后都别再催我了"], 3000, false],
  [["以后不用提醒我任何目标", "好吧"], 1440, false],
  [["以后别主动提我的计划了", "好的"], 125, false],
  [["以后别再提醒我练习书法", "可以继续提醒我练习书法了"], 1, true],
  [["我想一个人待会儿", "嗯"], 12, false],
  [["给我留点空间吧", "行"], 4, false],
  [["让我缓缓，先别问了"], 8, false],
  [["先不谈进度，好吗"], 1, false],
  [["我想安静一会儿", "嗯"], 31, true],
  [["朋友说今天别催我"], 3, true],
  [["他说，别再提醒我练习书法了", "好"], 15, true],
  [["“别问我”这句怎么翻译", "知道了"], 7, true],
]) reminder("含蓄拒绝", turns, minutes, allow)
for (const [turns, minutes, allow] of [
  [["我好累"], 1, false], [["我今天心情很糟"], 1, false], [["我有点崩溃"], 2, false],
  [["我难过得睡不着"], 3, false], [["我现在压力很大"], 5, false], [["我只想倾诉"], 1, false],
  [["我今天心情不好", "现在已经好多了，可以提醒我了"], 2, true],
  [["我很累", "休息好了，继续聊吧"], 6, true],
  [["我想静一静", "嗯嗯", "我缓过来了，继续聊吧"], 9, true],
  [["我好累", "还是让我自己静静吧", "好"], 12, false],
  [["有点难过，先别打扰我", "收到"], 5, false],
  [["压力很大，别问进度了", "唔"], 3, false],
  [["我现在只想安静一下", "嗯"], 21, false],
  [["今天不顺，我需要独处", "晚点说"], 9, false],
  [["想静静", "现在可以继续聊了", "还是别催我了"], 2, false],
  [["让我安静会儿", "可以提醒我了", "谢谢"], 3, true],
  [["我需要安静一下", "我朋友说可以提醒我了"], 15, false],
  [["我想独处", "‘可以提醒我了’用日语怎么说"], 2, false],
  [["我想静一静", "如果我说可以提醒我了会怎样"], 3, false],
  [["我想一个人安静一会儿", "能不能暂时别问我"], 7, false],
  [["今天超开心"], 1, true], [["终于放假啦"], 5, true], [["昨天很难过，今天好多了"], 1, true],
  [["同事最近压力很大"], 2, true], [["电影里的主角很累"], 2, true], [["我很累但睡了一觉就好了"], 4, true],
  [["我想静一静", "我现在好多了，可以继续聊了"], 6, true],
  [["我想静一静", "嗯"], 32, true],
]) reminder("情绪变化", turns, minutes, allow)

// Each family contrasts the user's own preference, two other people and an unseen subject.
for (const [left, right, absent, a, b, c] of [
  ["妈妈", "爸爸", "妹妹", "柳橙", "樱桃", "黄桃"],
  ["姐姐", "弟弟", "妈妈", "羽毛球", "网球", "游泳"],
  ["同事小溪", "朋友阿澄", "爸爸", "奶茶", "花茶", "豆浆"],
  ["朋友白露", "朋友小夏", "朋友思远", "徒步", "垂钓", "摄影"],
  ["女朋友", "同事", "爸爸", "长笛", "风琴", "吉他"],
  ["猫咪", "狗狗", "姐姐", "鸡肉", "鱼肉", "牛肉"],
  ["爸爸", "哥哥", "女朋友", "棋类", "木工", "插花"],
  ["同事松山", "同事南星", "同事叶子", "蓝色", "绿色", "白色"],
]) {
  const facts = ["我喜欢" + a, "我的" + left + "喜欢" + b, "我的" + right + "喜欢" + c]
  for (const [who, expected] of [["我", a], [left, b], [right, c], [absent, null]]) {
    add("多人关系", {kind: "people", facts, query: who + "喜欢什么？", expected, values: [a, b, c]})
  }
}

// Change message boundaries, citation grouping, summary order and relative date independently.
for (const [wish, enduring, expiredText, liveText, offset] of [
  ["今天不想喝柠檬水", "喜欢编织", "不想喝柠檬水", "喜欢编织", 480],
  ["今晚想吃鱼丸", "喜欢画油画", "想吃鱼丸", "喜欢画油画", -420],
  ["今天想去公园", "住在青岛", "想去公园", "住在青岛", 330],
  ["这周不想跑步", "喜欢读推理小说", "不想跑步", "喜欢读推理小说", 0],
  ["本周想种花", "喜欢小提琴", "想种花", "喜欢小提琴", 540],
  ["今天不想坐公交", "喜欢拍照", "不想坐公交", "喜欢拍照", -240],
  ["今晚不想打游戏", "喜欢看《远山》", "不想打游戏", "喜欢看《远山》", 345],
  ["今天想去划船", "喜欢喝乌龙茶", "想去划船", "喜欢喝乌龙茶", 60],
]) {
  const brief = "用户" + wish + "。", durable = "用户" + enduring + "。"
  const one = "我" + wish + "。", two = "我" + enduring + "。"
  for (const [turns, summary] of [
    [[one + two], [{refs: [1], text: brief + durable}]],
    [[two + one], [{refs: [1], text: durable + brief}]],
    [[one, two], [{refs: [1, 2], text: brief + durable}]],
    [[two, one], [{refs: [1], text: durable}, {refs: [2], text: brief}]],
    [[one + two], [{refs: [1], text: brief}, {refs: [1], text: durable}]],
  ]) add("跨天摘要", {kind: "summary", turns, summary, expiredText, liveText, offset, query: "上次还聊过什么？"})
}

for (const [first, second, a, b] of [
  ["我住杭州", "我喜欢摄影", "杭州", "摄影"],
  ["我叫远舟", "我喜欢攀岩", "远舟", "攀岩"],
  ["我喜欢奶酪", "我喜欢蜂蜜", "奶酪", "蜂蜜"],
  ["我喜欢《东，西》", "我喜欢《东西》", "《东，西》", "《东西》"],
  ["我喜欢猫", "我喜欢狗", "喜欢猫", "喜欢狗"],
  ["我住苏州", "我喜欢蓝莓", "苏州", "蓝莓"],
]) {
  for (const [turns, removed, kept, restore] of [
    [[first + "。", second + "。"], a, b, false],
    [[first + "。", second + "。"], b, a, true],
    [[first + "。" + second + "。"], a, b, true],
    [[first + "，" + second + "。"], b, a, false],
  ]) add("删除恢复", {kind: "deletion", turns, removed, kept, restore, query: "我喜欢什么？"})
}

export const holdout = cases
