export function OpenWatersAttribution() {
  return <details className="ais-data-sources">
    <summary>Online AIS data sources</summary>
    <p>Data via <a href="https://openwaters.io/api/ais/" target="_blank" rel="noreferrer">OpenWaters</a>.
      Positions and names are selected and formatted for display; not for navigation.</p>
    <p>Contains data under <a href="https://data.norge.no/nlod/en/2.0" target="_blank" rel="noreferrer">NLOD 2.0</a> distributed
      by the <a href="https://www.kystverket.no/sjotransport-og-havn/ais/tilgang-pa-ais-data/" target="_blank" rel="noreferrer">Norwegian Coastal Administration</a>.
      <a href="https://www.barentswatch.no/en/articles/api-terms-and-conditions/" target="_blank" rel="noreferrer"> Data delivered by BarentsWatch</a>.</p>
    <p>Source: <a href="https://www.digitraffic.fi/en/terms-of-service/" target="_blank" rel="noreferrer">Fintraffic / digitraffic.fi</a>,
      license <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a>.</p>
    <p>Contains information from the <a href="https://openwaters.io/ais/faq/license/" target="_blank" rel="noreferrer">Open Waters AIS volunteer database</a>,
      available under <a href="https://opendatacommons.org/licenses/odbl/1-0/" target="_blank" rel="noreferrer">ODbL 1.0</a>.</p>
    <p>Data: <a href="https://www.aishub.net" target="_blank" rel="noreferrer">AISHub contributors</a>.
      Data stays in memory for display and is not exported or forwarded. The aisstream upstream source is excluded
      because it has no published reuse permission.</p>
  </details>;
}
