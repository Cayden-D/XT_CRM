import { buildApp } from './app.js'
import { config } from './config.js'
import { db } from './db.js'
import { startCollectionQueue } from './integrations/1688-collection-queue.js'
import { startPerformanceSync } from './integrations/1688-performance-sync.js'
import { startImageWorker } from './integrations/image-workshop.js'
import { startChatReviewWorker } from './integrations/chat-review.js'
import {startCategoryRuleChecks} from './integrations/1688-category-rule-worker.js'
import { startListingSync } from './integrations/1688-listing-sync.js'
import { startOpCpaySettlement } from './integrations/opcpay-credits.js'

const app = await buildApp()
let stopCollectionQueue:()=>Promise<void>=async()=>{}
let stopPerformanceSync:()=>Promise<void>=async()=>{}
let stopImageWorker:()=>Promise<void>=async()=>{}
let stopChatReviewWorker:()=>Promise<void>=async()=>{}
let stopCategoryRules:()=>Promise<void>=async()=>{}
let stopListingSync:()=>Promise<void>=async()=>{}
let stopOpCpaySettlement:()=>Promise<void>=async()=>{}

async function shutdown(signal: string) {
  app.log.info({ signal }, 'Shutting down')
  await stopCollectionQueue()
  await stopPerformanceSync()
  await stopImageWorker()
  await stopChatReviewWorker()
  await stopCategoryRules()
  await stopListingSync()
  await stopOpCpaySettlement()
  await app.close()
  await db.end()
  process.exit(0)
}

process.on('SIGINT', () => void shutdown('SIGINT'))
process.on('SIGTERM', () => void shutdown('SIGTERM'))

try {
  await app.listen({ host: config.API_HOST, port: config.API_PORT })
  stopCollectionQueue=startCollectionQueue(error=>app.log.error({err:error},'1688 collection queue tick failed'))
  stopPerformanceSync=startPerformanceSync(error=>app.log.error({err:error},'1688 performance sync tick failed'))
  stopImageWorker=startImageWorker(error=>app.log.error({err:error},'image worker tick failed'))
  stopChatReviewWorker=startChatReviewWorker(error=>app.log.error({err:error},'chat review tick failed'))
  stopCategoryRules=startCategoryRuleChecks(error=>app.log.error({err:error},'1688 category rule check failed'))
  stopListingSync=startListingSync(error=>app.log.error({err:error},'1688 listing sync failed'))
  stopOpCpaySettlement=startOpCpaySettlement(()=>app.log.error('Alipay credit settlement worker failed'))
} catch (error) {
  app.log.error(error)
  await db.end()
  process.exit(1)
}
