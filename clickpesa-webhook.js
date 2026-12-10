// ClickPesa merchant webhook observation endpoint.
// This endpoint is intentionally observation-only: it never credits a customer wallet.
export function registerClickPesaWebhook(app) {
  app.post('/api/webhooks/clickpesa/merchant', (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const data = body.data && typeof body.data === 'object' ? body.data : {};
    const event = String(body.event || 'UNKNOWN').slice(0, 60);
    const record = {
      event,
      transactionId: String(data.id || '').slice(0, 100),
      status: String(data.status || '').slice(0, 40),
      paymentReference: String(data.paymentReference || '').slice(0, 120),
      orderReference: String(data.orderReference || '').slice(0, 120),
      amount: String(data.depositAmount ?? data.collectedAmount ?? '').slice(0, 30),
      currency: String(data.depositCurrency ?? data.collectedCurrency ?? '').slice(0, 12),
      channel: String(data.channel || '').slice(0, 60),
      checksumPresent: Boolean(body.checksum),
    };

    // Avoid logging payer phone numbers, customer names, secrets, or the full payload.
    console.info('[ClickPesa merchant webhook]', JSON.stringify(record));
    return res.status(200).json({
      received: true,
      event,
      walletCredited: false,
      message: 'Taarifa imepokelewa kwa majaribio tu; Wallet haijaongezewa salio.'
    });
  });
}
