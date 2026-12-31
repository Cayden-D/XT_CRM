import { useEffect, useRef, useState } from 'react'
import { CreditCard, LoaderCircle, RefreshCw, X } from 'lucide-react'
import { request } from './api'

const endpoint = '/api/users/team/credits/top-up'
const formatPoints = new Intl.NumberFormat('zh-CN')

type Plan = { skuId: string; priceVersion: number; name: string; price: string; points: number }
type Purchase = {
  actionId: string
  skuId: string | null
  priceVersion: number | null
  status: 'pending' | 'ready' | 'checking' | 'expired' | 'failed' | 'paid' | 'delivered' | 'refunded' | 'review' | 'closed'
  amount: number | null
  checkedAt: string | null
  monitoring: boolean
  qrUrl: string | null
}
type TopUp = { enabled: false } | { enabled: true; plans: Plan[]; purchase: Purchase | null }

export default function TeamCreditTopUp({ onBalanceChanged }: { onBalanceChanged: () => void }) {
  const [data, setData] = useState<TopUp | null>(null)
  const [purchase, setPurchase] = useState<Purchase | null>(null)
  const [checkoutOpen, setCheckoutOpen] = useState(false)
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [pollError, setPollError] = useState(false)
  const running = useRef(false)
  const attempt = useRef<(Pick<Plan, 'skuId' | 'priceVersion'> & { actionId: string }) | null>(null)
  const delivered = useRef<string | null>(null)
  const notifyDelivery = useRef(onBalanceChanged)

  useEffect(() => { notifyDelivery.current = onBalanceChanged }, [onBalanceChanged])

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    request<{ data: TopUp }>(endpoint, { signal: controller.signal })
      .then(({ data: result }) => {
        if (controller.signal.aborted) return
        setData(result)
      })
      .catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '读取充值套餐失败。') })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [revision])

  const watchedId = purchase?.monitoring && ['ready', 'checking', 'paid', 'expired'].includes(purchase.status) ? purchase.actionId : null
  useEffect(() => {
    if (!watchedId) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const { data: result } = await request<{ data: Purchase }>(`${endpoint}/purchase/${watchedId}`, { signal: controller.signal })
        if (controller.signal.aborted) return
        setPollError(false)
        setPurchase(current => current?.actionId === watchedId ? result : current)
      } catch {
        if (!controller.signal.aborted) setPollError(true)
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, 5000)
      }
    }
    timer = setTimeout(poll, 5000)
    return () => { controller.abort(); clearTimeout(timer) }
  }, [watchedId])

  useEffect(() => {
    if (purchase?.status !== 'delivered') return
    if (delivered.current !== purchase.actionId) {
      delivered.current = purchase.actionId
      notifyDelivery.current()
    }
    const timer = setTimeout(() => setCheckoutOpen(false), 6000)
    return () => clearTimeout(timer)
  }, [purchase])

  const buy = async (skuId: string, priceVersion: number, actionId?: string) => {
    if (running.current) return
    const previous = attempt.current
    const id = actionId ?? (previous?.skuId === skuId && previous.priceVersion === priceVersion ? previous.actionId : crypto.randomUUID())
    attempt.current = { skuId, priceVersion, actionId: id }
    running.current = true
    setBusy(true)
    setError('')
    setPollError(false)
    try {
      const { data: result } = await request<{ data: Purchase }>(`${endpoint}/purchase`, { method: 'POST', body: JSON.stringify(attempt.current) })
      setPurchase(result)
      setCheckoutOpen(true)
      setData(current => current?.enabled ? { ...current, purchase: result.status === 'pending' ? result : null } : current)
      if (result.status !== 'pending') attempt.current = null
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '购买入口暂不可用，请重试。')
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  const plans = data?.enabled ? data.plans : []
  const disabled = busy || loading
  const recovery = data?.enabled && data.purchase?.status === 'pending' ? data.purchase : null
  const checkout = purchase && checkoutOpen && <CheckoutPanel purchase={purchase} pollError={pollError} disabled={disabled}
    onClose={() => setCheckoutOpen(false)} onRestore={() => {
    if (purchase.skuId && purchase.priceVersion !== null) void buy(purchase.skuId, purchase.priceVersion, purchase.actionId)
  }} />
  const checkoutOnPlan = plans.some(plan => plan.skuId === purchase?.skuId)
  return <section className="team-credits-recharge" id="team-credits-recharge" tabIndex={-1} aria-labelledby="team-credits-recharge-title" aria-busy={disabled}>
    <div className="team-credits-recharge-heading">
      <h3 id="team-credits-recharge-title"><CreditCard size={17} aria-hidden="true" />支付宝充值</h3>
      <button className="shop-button" type="button" disabled={disabled} onClick={() => {
        setCheckoutOpen(false); setError(''); setPollError(false); setRevision(value => value + 1); onBalanceChanged()
      }}>
        {disabled ? <LoaderCircle className="spin" size={15} aria-hidden="true" /> : <RefreshCw size={15} aria-hidden="true" />}刷新充值
      </button>
    </div>
    {error && <p className="shop-feedback error" role="alert">{error}</p>}
    {recovery && !checkoutOpen && <div className="team-credits-recharge-heading">
      <p>有一笔购买入口待确认。</p>
      <button className="shop-button" type="button" disabled={disabled} onClick={() => {
        if (recovery.skuId && recovery.priceVersion !== null) void buy(recovery.skuId, recovery.priceVersion, recovery.actionId)
      }}>恢复购买入口</button>
    </div>}
    {plans.length > 0 ? <ul className="team-credits-plans">
      {plans.map(plan => <li key={plan.skuId}>
        <span><strong>{plan.name}</strong><small>{formatPoints.format(plan.points)} 积分</small></span>
        <button className="shop-button" type="button" disabled={disabled || Boolean(recovery)}
          onClick={() => void buy(plan.skuId, plan.priceVersion)} aria-label={`购买${plan.name}，¥${plan.price}`}>¥{plan.price} 购买</button>
        {purchase?.skuId === plan.skuId && checkout}
      </li>)}
    </ul> : data && <p>{data.enabled ? '当前没有可购买的积分套餐。' : '支付宝充值暂不可用。'}</p>}
    {!checkoutOnPlan && checkout}
  </section>
}

const statusLabels = {
  pending: '购买入口待确认。',
  ready: '等待扫码付款',
  checking: '支付确认中',
  expired: '二维码已过期',
  failed: '购买入口暂不可用，请重新选择套餐。',
  paid: '已支付，积分入账中',
  delivered: '支付成功',
  refunded: '订单已退款',
  review: '订单已支付，积分需要人工核对。',
  closed: '订单超过平台查单时限，付款结果待核对。',
}

function CheckoutPanel({ purchase, pollError, disabled, onClose, onRestore }: {
  purchase: Purchase; pollError: boolean; disabled: boolean; onClose: () => void; onRestore: () => void
}) {
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null)
  const qr = purchase.qrUrl
  const showQr = qr && brokenUrl !== qr
  return <div className="team-credits-checkout">
    <div className="team-credits-checkout-heading">
      <div role="status">
        <strong>{purchase.status === 'delivered'
          ? `支付成功，已到账 ${formatPoints.format(purchase.amount ?? 0)} 积分`
          : statusLabels[purchase.status]}</strong>
        {showQr && <p>请使用支付宝扫码。付款确认后，积分会自动到账。</p>}
        {purchase.status === 'expired' && purchase.monitoring && <p>已付款的订单仍在自动核实。</p>}
      </div>
      <button className="shop-icon" type="button" aria-label="关闭充值状态" onClick={onClose}><X size={16} aria-hidden="true" /></button>
    </div>
    {showQr && <img src={qr} alt="支付宝充值二维码" width={192} height={192} referrerPolicy="no-referrer"
      onError={() => setBrokenUrl(qr)} />}
    {(purchase.status === 'ready' || purchase.status === 'checking') && !showQr &&
      <p role="alert">二维码暂时无法显示。{qr && <button type="button" className="shop-button" onClick={() => setBrokenUrl(null)}>重载二维码</button>}</p>}
    {purchase.status === 'pending' && <button className="shop-button" type="button" disabled={disabled} onClick={onRestore}>恢复购买入口</button>}
    {pollError && <p>订单状态暂时无法读取，稍后会自动查询。</p>}
  </div>
}
