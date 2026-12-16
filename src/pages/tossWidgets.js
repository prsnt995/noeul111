// A missing or failed variant must never trigger the SDK default UI.
export async function renderTossWidgets(widgets, data, handles, disposed) {
  const methods = await widgets.renderPaymentMethods({
    selector: '#toss-methods', variantKey: data.variantKey,
  });
  if (disposed()) { await methods.destroy(); return false; }
  handles.push(methods);

  const agreement = await widgets.renderAgreement({
    selector: '#toss-agreement', variantKey: data.agreementVariantKey,
  });
  if (disposed()) { await agreement.destroy(); return false; }
  handles.push(agreement);

  return true;
}
