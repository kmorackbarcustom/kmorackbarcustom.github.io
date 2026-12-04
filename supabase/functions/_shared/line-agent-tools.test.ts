import {
  buildLineAgentTools,
  type CatalogProduct,
  loadProductCatalog,
  makeLineAgentRunner,
  prepareLineAgent,
} from "./line-agent-tools.ts";
import { CUSTOMER_ORDER_URL, LIFF_BOOKING_URL } from "./constants.ts";

const catalog: CatalogProduct[] = [
  {
    id: "zz1",
    brand: "Acme",
    model: "zz1",
    name: "Guard",
    price: 1200,
    category: "guard",
    allow_booking: true,
    allow_order: false,
    search_tags: " ซีซี วัน, zz1 ",
    aliases: " ซีซี วัน, 1 ",
  },
];

function product(overrides: Partial<CatalogProduct> = {}): CatalogProduct {
  return {
    ...catalog[0],
    id: "item-1",
    model: "model-a",
    name: "Guard",
    ...overrides,
  };
}

function productsWith(extra: CatalogProduct[]) {
  return [...extra];
}

function searchTool(tools: ReturnType<typeof buildLineAgentTools>) {
  const tool = tools.find((item) => item.function.name === "search_products");
  if (!tool) throw new Error("search_products tool missing");
  return tool.function;
}

Deno.test("U1 search tool lists each catalog model once with its tags and aliases", () => {
  const description = searchTool(buildLineAgentTools(catalog));
  const parameters = description.parameters as {
    properties: { model: { description: string } };
  };
  const text = parameters.properties.model.description;
  if (!text.startsWith("id รุ่นรถ เลือกจากรายชื่อนี้เท่านั้น")) throw new Error(text);
  if (!text.includes("zz1: ซีซี วัน")) throw new Error(text);
  if ((text.match(/^zz1:/gm) ?? []).length !== 1) throw new Error(text);
});

Deno.test("U2 model search returns every matching product in stable id order", async () => {
  const rows = productsWith([
    product({ id: "b", name: "Second" }),
    product({ id: "other", model: "model-b" }),
    product({ id: "a", name: "First" }),
    ...Array.from(
      { length: 23 },
      (_, i) => product({ id: `m${i}`, name: `Part ${i}` }),
    ),
  ]);
  const runner = makeLineAgentRunner(
    {
      rpc: () => {
        throw new Error("RPC must not run");
      },
    } as never,
    "uid",
    rows,
  );
  const result = await runner("search_products", { model: "model-a" });
  const names = [
    "First",
    "Second",
    ...Array.from({ length: 23 }, (_, i) => `Part ${i}`),
  ];
  const count =
    names.filter((name) => result.includes(`${name} (guard)`)).length;
  if (count !== 25) {
    throw new Error(`expected 25 products, got ${count}: ${result}`);
  }
  if (result.includes("model-b")) throw new Error(result);
  if (result.indexOf("First (guard)") > result.indexOf("Second (guard)")) {
    throw new Error("products are not id-sorted");
  }
});

Deno.test("U3 invalid, missing, and partial models return no prices or similar-model matches", async () => {
  const runner = makeLineAgentRunner(
    {
      rpc: () => {
        throw new Error("RPC must not run");
      },
    } as never,
    "uid",
    [
      product({ id: "forza750", model: "forza750", price: 9900 }),
    ],
  );
  for (const model of ["none", "", "unknown", "forza", undefined]) {
    const args = model === undefined ? {} : { model };
    const result = await runner("search_products", args);
    if (result.includes("บาท") || result.includes("9,900")) {
      throw new Error(result);
    }
    for (
      const expected of [
        "รุ่นนี้ไม่มีในระบบหรือระบุรุ่นไม่ได้",
        "ชื่อกำกวมให้ถามกลับ",
        "ทีมงานยืนยันราคา",
        "ต้องเข้าร้านไหม",
      ]
    ) {
      if (!result.includes(expected)) {
        throw new Error(`missing ${expected}: ${result}`);
      }
    }
    if (!result.includes("ส่งลิงก์ได้เฉพาะเมื่อเจตนาจอง/สั่งซื้อชัด")) {
      throw new Error(result);
    }
  }
});

Deno.test("U4 null catalog disables only product search without throwing", async () => {
  const tools = buildLineAgentTools(null);
  if (tools.length !== 3) {
    throw new Error(`expected 3 tools, got ${tools.length}`);
  }
  const runner = makeLineAgentRunner(
    { rpc: async () => ({ data: [], error: null }) } as never,
    "uid",
    null,
  );
  const result = await runner("search_products", { model: "zz1" });
  if (result !== "ค้นหาสินค้าไม่สำเร็จ") throw new Error(result);
  if (await runner("check_queue", {}) !== "ไม่มีข้อมูลคิวช่วงนี้") {
    throw new Error("queue tool unavailable");
  }
});

Deno.test("U5 catalog load failure is logged without customer data and preserves model reply tools", async () => {
  const originalError = console.error;
  const logs: unknown[][] = [];
  console.error = (...args: unknown[]) => logs.push(args);
  try {
    const agent = await prepareLineAgent({
      from: () => ({
        select: () => ({
          order: async () => ({ data: null, error: new Error("offline") }),
        }),
      }),
      rpc: async () => ({ data: null, error: new Error("offline") }),
    } as never, "synthetic-uid");
    if (agent.tools.length !== 3) {
      throw new Error("catalog failure removed tools");
    }
    if (!logs.length || JSON.stringify(logs).includes("synthetic-uid")) {
      throw new Error("failure log missing or contains customer data");
    }
    if (
      await agent.runTool("search_products", { model: "zz1" }) !==
        "ค้นหาสินค้าไม่สำเร็จ"
    ) {
      // Keep an explicit assertion for graceful product-tool failure; the model loop can still answer.
      throw new Error("product search did not fail closed");
    }
  } finally {
    console.error = originalError;
  }
});

Deno.test("U6 catalog is loaded once and bound to both tool list and runner", async () => {
  let loads = 0;
  const client = {
    from: (table: string) => {
      if (table !== "products") throw new Error(`unexpected table ${table}`);
      return {
        select: () => ({
          order: async () => {
            loads++;
            return { data: [product()], error: null };
          },
        }),
      };
    },
    rpc: () => {
      throw new Error("product search must stay in memory");
    },
  } as never;
  const agent = await prepareLineAgent(client, "synthetic-uid");
  if (loads !== 1) throw new Error(`expected one catalog load, got ${loads}`);
  const description = searchTool(agent.tools).parameters as {
    properties: { model: { description: string } };
  };
  if (!description.properties.model.description.includes("model-a:")) {
    throw new Error("tool lacks loaded catalog");
  }
  const result = await agent.runTool("search_products", { model: "model-a" });
  if (!result.includes("Guard") || loads !== 1) {
    throw new Error(`runner did not reuse catalog: ${result}`);
  }
});

Deno.test("U7 matching products retain booking, order, and either groups with their links", async () => {
  const rows = [
    product({ id: "a", allow_booking: true, allow_order: false }),
    product({ id: "b", allow_booking: false, allow_order: true }),
    product({ id: "c", allow_booking: true, allow_order: true }),
  ];
  const result = await makeLineAgentRunner(
    {
      rpc: () => {
        throw new Error("RPC must not run");
      },
    } as never,
    "uid",
    rows,
  )("search_products", { model: "model-a" });
  for (
    const expected of [
      "ต้องเอารถเข้าร้าน",
      "สั่งผลิตได้เลยไม่ต้องเข้าร้าน",
      "จองคิวหรือสั่งผลิตก็ได้",
      "บาท",
      LIFF_BOOKING_URL,
      CUSTOMER_ORDER_URL,
    ]
  ) {
    if (!result.includes(expected)) {
      throw new Error(`missing ${expected}: ${result}`);
    }
  }
});

Deno.test("catalog load orders by id and reports a full PostgREST page", async () => {
  let orderedBy = "";
  let logged = false;
  const originalError = console.error;
  console.error = (...args: unknown[]) => {
    if (String(args[0]).includes("1000")) logged = true;
  };
  try {
    await loadProductCatalog(
      {
        from: () => ({
          select: () => ({
            order: async (column: string) => {
              orderedBy = column;
              return {
                data: Array.from(
                  { length: 1000 },
                  (_, i) => product({ id: String(i).padStart(4, "0") }),
                ),
                error: null,
              };
            },
          }),
        }),
      } as never,
    );
  } finally {
    console.error = originalError;
  }
  if (orderedBy !== "id" || !logged) {
    throw new Error(`order=${orderedBy}, full-page log=${logged}`);
  }
});
