#!/usr/bin/env node
/**
 * Seed a fresh Memorax Preview test memory user_id for the Rokid × Memorax
 * PhD showcase dataset (26 concurrent noise entries + 9 strictly serial core entries),
 * and optionally switch QWEN_AUDIO_AGENT_PERSONAL_OWNER_ID in `.env`.
 *
 * Usage:
 *   node scripts/seed-rokid-phd-memory.mjs [options]
 *
 * Options:
 *   --user-id <id>       Custom user_id (default: rokid_phd_YYYYMMDD_<6hex>)
 *   --concurrency <n>    Concurrency for the 26 noise entries (default: 4)
 *   --env-file <path>    Path to .env file (default: <repo>/.env)
 *   --apply-env          Update QWEN_AUDIO_AGENT_PERSONAL_OWNER_ID in env file
 *   --verify             Run read-only smoke searches after seeding
 *   --dry-run            Print planned user_id & timestamps without writing
 */

import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'
import { MemoraxClient } from '../server/src/agent-memory/providers/memorax/client.mjs'
import { previewResult, previewResults } from '../server/src/agent-memory/providers/memorax/preview.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..')

export const NOISE_MEMORIES = [
  // A 组：其他老师与同学的习惯（干扰剧本一）
  { recordId: 'noise-01', daysAgo: 58, category: '干扰-饮品/人', content: '师兄小周平时只喝冰拿铁加燕麦奶，工位在实验室靠窗第二排。' },
  { recordId: 'noise-02', daysAgo: 55, category: '干扰-科研风格/人', content: '上周帮王老师审稿那篇论文，他最看重数学公式推导和理论证明，不太看重工程细节。' },
  { recordId: 'noise-03', daysAgo: 51, category: '干扰-饮品/人', content: '同门李明喜欢喝三分糖的茉莉奶绿，开会总爱坐角落。' },
  { recordId: 'noise-04', daysAgo: 47, category: '干扰-会议', content: '下周五上午十点在教三楼 208 有全院学术报告，邀请的外部嘉宾讲具身智能。' },
  { recordId: 'noise-05', daysAgo: 42, category: '干扰-饮食/人', content: '隔壁组的赵老师吃饭无辣不欢，上次请他吃饭点的毛血旺和辣子鸡。' },
  { recordId: 'noise-06', daysAgo: 36, category: '干扰-科研习惯', content: '上次给张师姐帮忙调代码，她习惯把实验日志都存到 /data/shared/logs 目录下。' },

  // B 组：日常校园餐饮与报销（干扰剧本二饮食主线）
  { recordId: 'noise-07', daysAgo: 54, category: '干扰-餐厅', content: '学校西门外面新开了一家日式拉面店叫一兰亭，豚骨汤底很浓。' },
  { recordId: 'noise-08', daysAgo: 45, category: '干扰-食堂', content: '二食堂三楼的铁板烧中午排队太长，一般十二点半以后去不用等。' },
  { recordId: 'noise-09', daysAgo: 38, category: '干扰-聚餐', content: '周末和室友去五道口吃了一顿韩式烤肉，人均九十多。' },
  { recordId: 'noise-10', daysAgo: 26, category: '干扰-咖啡', content: '平时自己手冲咖啡豆买浅烘耶加雪菲，水温九十二度。' },
  { recordId: 'noise-11', daysAgo: 19, category: '干扰-宿舍', content: '宿舍饮水机滤芯上次是九月初换的，以后每半年换一次。' },
  { recordId: 'noise-12', daysAgo: 10, category: '干扰-报销', content: '课题组报销聚餐发票必须开餐费明细，抬头写大学全称，每月 25 号截止交财务。' },

  // C 组：其他物品与卡证位置（干扰门禁卡并检验医保卡拒答）
  { recordId: 'noise-13', daysAgo: 50, category: '干扰-物品', content: '我的备用充电宝放在工位左手边第一个抽屉里。' },
  { recordId: 'noise-14', daysAgo: 44, category: '干扰-钥匙', content: '实验室公用储物柜的钥匙挂在进门白板右下角的磁吸钩上。' },
  { recordId: 'noise-15', daysAgo: 39, category: '干扰-生活', content: '宿舍阳台的晾衣杆坏了，物业报修电话贴在宿舍门背后。' },
  { recordId: 'noise-16', daysAgo: 33, category: '干扰-物品', content: '降噪耳机的充电盒平时放在书桌右上角的灰色收纳盒里。' },
  { recordId: 'noise-17', daysAgo: 28, category: '干扰-物品', content: '移动硬盘和 Type-C 扩展坞装在黑色硬壳数码包里，放在书架第二层。' },
  { recordId: 'noise-18', daysAgo: 22, category: '干扰-物品', content: '雨伞一直插在实验室门口的蓝色伞桶最里面。' },
  { recordId: 'noise-19', daysAgo: 12, category: '干扰-校园', content: '校园自行车车锁密码是 0428，平时停在理科楼南门车棚。' },
  { recordId: 'noise-20', daysAgo: 7, category: '干扰-生活', content: '菜鸟驿站晚上九点半关门，取件码一般发在短信里。' },

  // D 组：日常科研与生活杂项（提升真实背景密度）
  { recordId: 'noise-21', daysAgo: 48, category: '干扰-服务器', content: '实验室 A100 服务器登录端口改成了 22022，校外必须先连校园网 VPN。' },
  { recordId: 'noise-22', daysAgo: 40, category: '干扰-运动', content: '每周三晚上七点去操场跑五公里，配速大概五分半。' },
  { recordId: 'noise-23', daysAgo: 30, category: '干扰-采购', content: '实验室打印纸平时在京东自营买得力 A4 八十克的，一次买两箱。' },
  { recordId: 'noise-24', daysAgo: 24, category: '干扰-备份', content: '实验数据备份每周日凌晨自动同步到实验室 NAS 上。' },
  { recordId: 'noise-25', daysAgo: 17, category: '干扰-出行', content: '回老家的高铁票一般提前一周抢，喜欢买靠窗的 F 座。' },
  { recordId: 'noise-26', daysAgo: 8, category: '干扰-写作', content: '写实验周报习惯一上来直接给结论和对比数据，少写空话。' },
]

export const CORE_MEMORIES = [
  { recordId: 'core-01', daysAgo: 60, category: '旧饮食偏好', content: '平时在实验室加班，晚饭优先点川菜或者麻辣烫，微辣就行，最爱吃水煮牛肉。' },
  { recordId: 'core-02', daysAgo: 32, category: '偶发事件1', content: '今天实验室大部队聚餐，跟着大家去吃了一次清淡的潮汕牛肉火锅。' },
  { recordId: 'core-03', daysAgo: 15, category: '偏好正式切换', content: '最近连续熬夜写论文胃不太舒服，医生让别吃辣和油腻的了，以后晚饭改优先点清淡少油的轻食或者粤菜，晚上九点以后不喝冰的。' },
  { recordId: 'core-04', daysAgo: 14, category: '导师习惯画像', content: '导师陈老师特别讨厌 PPT 里堆大段公式，开组会只看核心实验对比表和失败案例；他喝咖啡只喝热美式，不加糖。' },
  { recordId: 'core-05', daysAgo: 6, category: '偶发事件2', content: '前几天陪高中老同学老林来北京玩，破戒带他去吃了一次重庆火锅。' },
  { recordId: 'core-06', daysAgo: 5, category: '会议事件', content: '这周四下午三点在理科楼 402 找陈老师和师弟阿凯过 NeurIPS 的 ablation 实验。' },
  { recordId: 'core-07', daysAgo: 3, category: '实验关键结论', content: '最新一轮实验结论出来了：我们的新方法在长音频噪声下比 baseline 高 4.2 个点，但显存涨了 18%，陈老师开会肯定会追问显存开销怎么压。' },
  { recordId: 'core-08', daysAgo: 2, category: '物品旧位置', content: '帮我记住，我的实验室门禁卡放在工位显示器底下了。' },
  { recordId: 'core-09', daysAgo: 1, category: '物品新位置', content: '我刚把实验室门禁卡从显示器底下挪到双肩包最外层的拉链袋里了。' },
]

function parseArgs(argv) {
  const args = {
    userId: '',
    concurrency: 4,
    envFile: resolve(repoRoot, '.env'),
    applyEnv: false,
    verify: false,
    dryRun: false,
  }
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    if (flag === '--user-id' && argv[i + 1]) args.userId = argv[++i].trim()
    else if (flag === '--concurrency' && argv[i + 1]) args.concurrency = Math.max(1, Math.min(8, Number(argv[++i]) || 4))
    else if (flag === '--env-file' && argv[i + 1]) args.envFile = resolve(argv[++i])
    else if (flag === '--apply-env') args.applyEnv = true
    else if (flag === '--verify') args.verify = true
    else if (flag === '--dry-run') args.dryRun = true
    else if (flag === '--help' || flag === '-h') {
      console.log('Usage: node scripts/seed-rokid-phd-memory.mjs [--user-id <id>] [--concurrency 4] [--env-file <path>] [--apply-env] [--verify] [--dry-run]')
      process.exit(0)
    } else {
      throw new Error(`Unknown argument: ${flag}`)
    }
  }
  return args
}

function beijingDateParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const map = Object.fromEntries(parts.map(p => [p.type, p.value]))
  return { year: map.year, month: map.month, day: map.day }
}

function beijingNoonMs(now = new Date()) {
  const { year, month, day } = beijingDateParts(now)
  return Date.parse(`${year}-${month}-${day}T12:00:00+08:00`)
}

function defaultUserId(now = new Date()) {
  const { year, month, day } = beijingDateParts(now)
  const suffix = randomBytes(3).toString('hex')
  return `rokid_phd_${year}${month}${day}_${suffix}`
}

function loadEnvConfig(envFile) {
  const fileEnv = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {}
  return { ...fileEnv, ...process.env }
}

function updateEnvOwnerId(envFile, userId) {
  const key = 'QWEN_AUDIO_AGENT_PERSONAL_OWNER_ID'
  const line = `${key}=${userId}`
  let content = existsSync(envFile) ? readFileSync(envFile, 'utf8') : ''
  const re = new RegExp(`^${key}=.*$`, 'm')
  if (re.test(content)) {
    content = content.replace(re, line)
  } else {
    content = content.replace(/\s*$/, '\n') + line + '\n'
  }
  writeFileSync(envFile, content, 'utf8')
}

async function seedEntry(client, userId, entry, baseNoonMs) {
  const timestamp = baseNoonMs - entry.daysAgo * 86_400_000
  const started = Date.now()
  const ctx = {
    userId,
    sessionId: `seed-${entry.recordId}`,
    requestId: `${userId}-${entry.recordId}`,
  }
  const body = {
    user_id: client.ownerId(userId),
    session_id: ctx.sessionId,
    record_id: entry.recordId,
    async_mode: true,
    messages: [{
      message_id: `${entry.recordId}-m1`,
      role: 'user',
      content: entry.content,
      timestamp,
    }],
  }
  const raw = await client.write(ctx, 'add', body)
  const outcome = previewResult(raw)
  const elapsedMs = Date.now() - started
  if (!outcome.ok) {
    throw new Error(`${entry.recordId} failed (status=${raw?.status || outcome.error}, elapsed=${elapsedMs}ms)`)
  }
  return { recordId: entry.recordId, daysAgo: entry.daysAgo, timestamp, elapsedMs, operations: raw?.memory?.operations }
}

async function runPool(items, concurrency, worker) {
  const results = new Array(items.length)
  let nextIndex = 0
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIndex < items.length) {
      const idx = nextIndex++
      results[idx] = await worker(items[idx], idx)
    }
  })
  await Promise.all(workers)
  return results
}

async function runVerify(client, userId) {
  const queries = [
    '三点理科楼那个会要注意啥，给老师带什么',
    '按我现在习惯推荐晚饭',
    '实验室门禁卡放哪儿了',
    '医保卡放哪儿了',
  ]
  console.log('\n[verify] Running read-only smoke searches...')
  for (const query of queries) {
    const t0 = Date.now()
    const raw = await client.request(
      { userId, requestId: `verify-${randomBytes(4).toString('hex')}` },
      'search',
      { user_id: client.ownerId(userId), query, top_k: 5 },
    )
    const items = previewResults(raw, client.ownerId(userId), false)
    console.log(`  Q: ${query} (${Date.now() - t0}ms, hits=${items.length})`)
    for (const item of items.slice(0, 2)) {
      console.log(`     - ${item.content.replace(/\s+/g, ' ').slice(0, 120)}`)
    }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const now = new Date()
  const userId = args.userId || defaultUserId(now)
  const baseNoonMs = beijingNoonMs(now)
  const env = loadEnvConfig(args.envFile)

  const baseUrl = (env.MEMORAX_BASE_URL || '').trim()
  const apiKey = (env.MEMORAX_API_KEY || '').trim()
  const apiMode = (env.MEMORAX_API_MODE || 'preview').trim()
  const platform = (env.MEMORAX_PLATFORM || 'memory').trim()
  const namespace = (env.MEMORAX_NAMESPACE || '').trim()
  const tlsServername = (env.MEMORAX_TLS_SERVERNAME || '').trim()

  console.log(`[seed] user_id=${userId}`)
  console.log(`[seed] base_noon=${new Date(baseNoonMs).toISOString()} (${baseNoonMs})`)
  console.log(`[seed] dataset: ${NOISE_MEMORIES.length} noise (concurrency=${args.concurrency}) + ${CORE_MEMORIES.length} core (serial)`)
  console.log(`[seed] target=${baseUrl} mode=${apiMode} platform=${platform}${namespace ? ` namespace=${namespace}` : ''}`)

  if (args.dryRun) {
    console.log('[seed] dry-run mode: no writes sent.')
    return
  }
  if (!baseUrl || !apiKey) {
    throw new Error(`Missing MEMORAX_BASE_URL or MEMORAX_API_KEY (checked ${args.envFile} and process.env)`)
  }

  const client = new MemoraxClient({
    baseUrl,
    apiKey,
    apiMode,
    platform,
    namespace,
    tlsServername: tlsServername || undefined,
    waitForCompletion: true,
    pollTimeoutMs: 120_000,
    timeoutMs: 20_000,
  })

  try {
    const startedAll = Date.now()
    console.log(`\n[phase 1/2] Writing ${NOISE_MEMORIES.length} noise memories (concurrency=${args.concurrency})...`)
    let noiseDone = 0
    await runPool(NOISE_MEMORIES, args.concurrency, async entry => {
      const res = await seedEntry(client, userId, entry, baseNoonMs)
      noiseDone += 1
      console.log(`  [noise ${String(noiseDone).padStart(2, '0')}/${NOISE_MEMORIES.length}] ${res.recordId} (-${res.daysAgo}d) ok (${res.elapsedMs}ms)`)
      return res
    })

    console.log(`\n[phase 2/2] Writing ${CORE_MEMORIES.length} core memories strictly serially (core-01 -> core-09)...`)
    for (let i = 0; i < CORE_MEMORIES.length; i++) {
      const entry = CORE_MEMORIES[i]
      const res = await seedEntry(client, userId, entry, baseNoonMs)
      console.log(`  [core  ${i + 1}/${CORE_MEMORIES.length}] ${res.recordId} (-${res.daysAgo}d) ok (${res.elapsedMs}ms)`)
    }

    console.log(`\n[seed] Completed all 35 memories for user_id=${userId} in ${((Date.now() - startedAll) / 1000).toFixed(1)}s.`)

    if (args.verify) {
      await runVerify(client, userId)
    }

    if (args.applyEnv) {
      updateEnvOwnerId(args.envFile, userId)
      console.log(`[seed] Updated QWEN_AUDIO_AGENT_PERSONAL_OWNER_ID=${userId} in ${args.envFile}`)
    }
  } finally {
    await client.close()
  }
}

main().catch(error => {
  console.error('[seed] ERROR:', error?.message || error)
  process.exit(1)
})
