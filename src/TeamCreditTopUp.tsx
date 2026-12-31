import { useEffect, useRef, useState } from 'react'
import { CreditCard, ExternalLink, LoaderCircle, RefreshCw } from 'lucide-react'
import { request } from './api'

const endpoint = '/api/users/team/credits/top-up'
const formatPoints = new Intl.NumberFormat('zh-CN')

type Plan = { skuId: string; priceVersion: number; name: string; price: string; points: number }
type Operation = {
  actionId: string
  skuId: string | null
  priceVersion: number | null
  status: 'pending' | 'ready' | 'expired' | 'failed' | 'confirmed' | 'delivered'
  amount: number | null
  purchaseUrl: string | null
  qrUrl: string | null
}
type TopUp = { enabled: false } | {
  enabled: true
  plans: Plan[]
  balance: number | null
  transferable: number
  purchase: Operation | null
  redeem: Operation | null
}

export default function TeamCreditTopUp({ onDelivered }: { onDelivered: () => void }) {
  const [data, setData] = useState<TopUp | null>(null)
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState<'purchase' | 'redeem' | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const running = useRef(false)
  const purchaseAttempt = useRef<(Pick<Plan, 'skuId' | 'priceVersion'> & { actionId: string }) | null>(null)
  const redeemAttempt = useRef<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    request<{ data: TopUp }>(endpoint, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setData(result.data) })
      .catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '读取支付宝权益失败。') })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [revision])

  const refresh = () => { setError(''); setRevision(value => value + 1) }
  const run = async (kind: 'purchase' | 'redeem', body: object) => {
    if (running.current) return
    running.current = true
    setBusy(kind)
    setError('')
    setNotice('')
    try {
      const { data: result } = await request<{ data: Operation }>(`${endpoint}/${kind}`, { method: 'POST', body: JSON.stringify(body) })
      setData(previous => previous?.enabled ? { ...previous, [kind]: result } : previous)
      if (kind === 'purchase' && result.status !== 'pending') purchaseAttempt.current = null
      if (kind === 'redeem' && (result.status === 'delivered' || result.status === 'failed')) redeemAttempt.current = null
      if (result.status === 'delivered') {
        setNotice(`已转入 ${formatPoints.format(result.amount ?? 0)} 团队积分。`)
        onDelivered()
        refresh()
      } else if (result.status === 'failed' || result.status === 'expired') {
        setNotice(kind === 'purchase' ? '该购买入口不可用，请刷新权益后重新选择套餐。' : '本次积分转入未完成，请刷新权益后重试。')
        refresh()
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '操作未完成，请重试。')
    } finally {
      running.current = false
      setBusy(null)
    }
  }
  const buy = (skuId: string, priceVersion: number, actionId?: string) => {
    const previous = purchaseAttempt.current
    const id = actionId ?? (previous?.skuId === skuId && previous.priceVersion === priceVersion ? previous.actionId : crypto.randomUUID())
    purchaseAttempt.current = { skuId, priceVersion, actionId: id }
    void run('purchase', purchaseAttempt.current)
  }
  const redeem = (actionId?: string) => {
    const id = actionId ?? redeemAttempt.current ?? crypto.randomUUID()
    redeemAttempt.current = id
    void run('redeem', { actionId: id })
  }

  if (!data?.enabled && !error) return null
  const view = data?.enabled ? data : null
  const purchase = view?.purchase
  const transfer = view?.redeem
  const purchasePending = purchase?.status === 'pending'
  const transferPending = transfer?.status === 'pending' || transfer?.status === 'confirmed'
  const disabled = busy !== null || loading

  return <section className="team-credits-recharge" aria-labelledby="team-credits-recharge-title" aria-busy={disabled}>
    <div className="team-credits-recharge-heading">
      <h3 id="team-credits-recharge-title"><CreditCard size={17} aria-hidden="true" />支付宝充值</h3>
      <button className="shop-button" type="button" disabled={disabled} onClick={refresh}>
        {disabled ? <LoaderCircle className="spin" size={15} aria-hidden="true" /> : <RefreshCw size={15} aria-hidden="true" />}刷新权益
      </button>
    </div>
    {error && <p className="shop-feedback error" role="alert">{error}</p>}
    {notice && <p className="shop-feedback" role="status">{notice}</p>}
    {view && <>
      <div className="team-credits-wallet">
        <p>支付宝可用积分 <strong>{view.balance !== null ? formatPoints.format(view.balance) : '暂不可查询'}</strong></p>
        {transferPending ? <button type="button" className="shop-button primary" disabled={disabled} onClick={() => redeem(transfer.actionId)}>继续转入</button>
          : view.transferable > 0 && <button className="shop-button primary" type="button" disabled={disabled} onClick={() => redeem()}>转入团队积分</button>}
      </div>
      {transferPending && <p role="status">上次转入仍在确认中。继续处理会使用原业务编号。</p>}
      {view.plans.length > 0 && view.balance === 0 && <p>支付宝积分不足，选择一个套餐购买。购买后刷新权益，再转入团队积分。</p>}
      {view.plans.length > 0 && !purchasePending && <ul className="team-credits-plans">
        {view.plans.map(plan => <li key={plan.skuId}>
          <span><strong>{plan.name}</strong><small>{formatPoints.format(plan.points)} 积分</small></span>
          <button className="shop-button" type="button" disabled={disabled} onClick={() => buy(plan.skuId, plan.priceVersion)} aria-label={`购买${plan.name}，¥${plan.price}`}>¥{plan.price} 购买</button>
        </li>)}
      </ul>}
      {purchasePending && purchase.skuId && purchase.priceVersion !== null && <div className="team-credits-wallet">
        <p role="status">购买入口待确认。</p>
        <button className="shop-button" type="button" disabled={disabled} onClick={() => buy(purchase.skuId!, purchase.priceVersion!, purchase.actionId)}>恢复购买入口</button>
      </div>}
      {purchase?.status === 'ready' && purchase.purchaseUrl && <div className="team-credits-checkout">
        <p>完成支付宝购买后，请刷新权益。</p>
        <a className="shop-button primary" href={purchase.purchaseUrl} target="_blank" rel="noreferrer">打开支付宝<ExternalLink size={14} aria-hidden="true" /></a>
        {purchase.qrUrl && <a className="shop-button" href={purchase.qrUrl} target="_blank" rel="noreferrer">查看付款二维码</a>}
      </div>}
      {view.balance !== null && view.plans.length === 0 && !purchase && <p>当前没有可购买的积分套餐。</p>}
    </>}
  </section>
}
