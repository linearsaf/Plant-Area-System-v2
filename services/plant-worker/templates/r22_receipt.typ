#let data = json("data.json")

#set page(
  paper: "a4",
  margin: (top: 14mm, bottom: 16mm, left: 13mm, right: 13mm),
  footer: context [
    #line(length: 100%, stroke: 0.4pt + rgb("#d1d5db"))
    #v(3pt)
    #grid(
      columns: (1fr, auto),
      text(size: 7.5pt, fill: rgb("#6b7280"))[
        TQ-CMMS / Consumable Room · #data.number
      ],
      text(size: 7.5pt, fill: rgb("#6b7280"))[
        Halaman #counter(page).display("1 / 1", both: true)
      ],
    )
  ],
)

#set text(
  font: ("DejaVu Sans", "Liberation Sans"),
  size: 9pt,
  fill: rgb("#111827"),
)

#block(below: 10pt)[
  #text(size: 7.5pt, weight: "bold", fill: rgb("#6b7280"), tracking: 0.05em)[
    TQ-CMMS / CONSUMABLE ROOM
  ]
  #v(2pt)
  #text(size: 16pt, weight: "bold", fill: rgb("#111827"))[#data.title]
  #v(3pt)
  #text(font: ("DejaVu Sans Mono", "DejaVu Sans"), size: 12pt, weight: "bold")[#data.number]
  #v(2pt)
  #text(size: 8.5pt, fill: rgb("#4b5563"))[#data.createdAtWib · Dokumen final]
]

#line(length: 100%, stroke: 0.8pt + rgb("#374151"))
#v(8pt)

#grid(
  columns: (1fr, 1fr),
  column-gutter: 12pt,
  row-gutter: 6pt,
  ..data.metadataRows.map(item => [
    #text(size: 7.5pt, fill: rgb("#6b7280"))[#item.label]
    #v(1pt)
    #if item.mono [
      #text(font: ("DejaVu Sans Mono", "DejaVu Sans"), size: 8.5pt, weight: "medium")[#item.value]
    ] else [
      #text(size: 8.5pt, weight: "medium")[#item.value]
    ]
  ])
)

#v(10pt)

#let col_widths = if data.isPicklist {
  (26pt, 1fr, 95pt, 68pt, 48pt)
} else {
  (26pt, 1fr, 78pt, 54pt)
}

#let header_cells = if data.isPicklist {
  (
    [*No.*],
    [*MMID / Material*],
    [*Jumlah SAP*],
    [*Jumlah R22*],
    [*Satuan*],
  )
} else {
  (
    [*No.*],
    [*MMID / Material*],
    [*Jumlah R22*],
    [*Satuan*],
  )
}

#let data_rows = ()
#for row in data.lines {
  let no_cell = [#text(size: 8.5pt)[#str(row.lineNo)]]
  let mat_cell = [
    #text(font: ("DejaVu Sans Mono", "DejaVu Sans"), size: 8.2pt, weight: "bold")[#row.mmid]
    #text(size: 8.5pt, weight: "bold")[ · #row.primaryName]
    #if row.description != "" [
      \ #text(size: 7.5pt, fill: rgb("#4b5563"))[#row.description]
    ]
  ]
  let qty_cell = [#text(size: 8.5pt, weight: "medium")[#row.quantityDisplay]]
  let unit_cell = [#text(size: 8.5pt)[#row.unit]]

  if data.isPicklist {
    let sap_cell = if row.sapPrimary != "" {
      [
        #text(size: 8.5pt)[#row.sapPrimary]
        #if row.sapDetail != "" [
          \ #text(size: 7.3pt, fill: rgb("#4b5563"))[#row.sapDetail]
        ]
      ]
    } else {
      [#text(size: 8pt, fill: rgb("#4b5563"))[Input R22]]
    }
    data_rows = data_rows + (no_cell, mat_cell, sap_cell, qty_cell, unit_cell)
  } else {
    data_rows = data_rows + (no_cell, mat_cell, qty_cell, unit_cell)
  }
}

#table(
  columns: col_widths,
  align: (_, _) => left + top,
  inset: (x: 5pt, y: 6pt),
  stroke: (_, y) => if y == 0 {
    (bottom: 0.9pt + rgb("#374151"), top: 0.5pt + rgb("#d1d5db"))
  } else {
    (bottom: 0.4pt + rgb("#e5e7eb"))
  },
  fill: (_, y) => if y == 0 { rgb("#f3f4f6") } else { none },
  table.header(repeat: true, ..header_cells),
  ..data_rows,
)

#v(6pt)
#text(size: 8pt, fill: rgb("#4b5563"))[#str(data.lineCount) item tercatat pada dokumen ini.]

#v(18pt)
#block(breakable: false)[
  #grid(
    columns: (1fr, 1fr),
    column-gutter: 32pt,
    [
      #align(center)[
        #text(size: 8.5pt, fill: rgb("#4b5563"))[Peminta]
        #v(36pt)
        #line(length: 100%, stroke: 0.6pt + rgb("#374151"))
        #v(3pt)
        #text(size: 8.5pt, weight: "bold")[#data.requesterName]
      ]
    ],
    [
      #align(center)[
        #text(size: 8.5pt, fill: rgb("#4b5563"))[Dicatat oleh]
        #v(36pt)
        #line(length: 100%, stroke: 0.6pt + rgb("#374151"))
        #v(3pt)
        #text(size: 8.5pt, weight: "bold")[#data.actorName]
      ]
    ],
  )
]
