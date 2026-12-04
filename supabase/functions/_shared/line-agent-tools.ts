import { createServiceClient } from "./database.ts";
import { getCustomerContext } from "./customer-context.ts";
import {
  CUSTOMER_ORDER_URL,
  dateOnlyInBangkok,
  LIFF_BOOKING_URL,
} from "./constants.ts";
import type { ToolDef, ToolRunner } from "./ai-providers.ts";

export type CatalogProduct = {
  id: string;
  brand: string | null;
  model: string | null;
  name: string;
  price: number;
  category: string;
  allow_booking: boolean;
  allow_order: boolean;
  search_tags: string | null;
  aliases: string | null;
};
type MatchedProduct = CatalogProduct;
type QueueDay = { work_date: string; units: number; is_over_capacity: boolean };

const CATALOG_COLUMNS =
  "id,brand,model,name,price,category,allow_booking,allow_order,search_tags,aliases";

export async function loadProductCatalog(
  supabase: ReturnType<typeof createServiceClient>,
): Promise<CatalogProduct[]> {
  const { data, error } = await supabase.from("products").select(
    CATALOG_COLUMNS,
  )
    .order("id", { ascending: true });
  if (error) throw error;
  const products = (data ?? []) as CatalogProduct[];
  // PostgREST returns at most 1000 rows by default. A full page may mean the catalog was truncated.
  if (products.length === 1000) {
    console.error(
      "[line-agent] product catalog reached the 1000-row PostgREST limit",
    );
  }
  return products;
}

function formatProducts(products: MatchedProduct[]): string {
  if (products.length === 0) {
    return "ไม่พบสินค้าที่ตรงกับคำค้นนี้ในระบบ ถ้าลูกค้ายังไม่ได้บอกชัดว่าต้องการรุ่นรถ/ชิ้นส่วนอะไร ให้ถามกลับก่อน ห้ามเดาลิงก์เอง " +
      "แต่ถ้าลูกค้าบอกรุ่นรถและชิ้นส่วนที่ต้องการมาแล้วชัดเจน (แม้ระบบไม่มีข้อมูลราคารุ่นนี้) ให้ส่งลิงก์ที่ตรงกับงานทันที " +
      "(งานที่ต้องเอารถเข้าร้าน -> ลิงก์จองคิว, สั่งผลิต/สั่งซื้อได้เลยไม่ต้องเข้าร้าน -> ลิงก์สั่งผลิต) พร้อมบอกว่าราคาให้ทีมงานยืนยันอีกที " +
      "ห้ามใช้ 'ไม่มีข้อมูลในระบบ' เป็นเหตุผลไม่ส่งลิงก์";
  }
  const line = (p: MatchedProduct) =>
    `- ${
      [p.brand, p.model].filter(Boolean).join(" ")
    } ${p.name} (${p.category}): ${p.price.toLocaleString("th-TH")} บาท`;
  const groups: string[] = [];
  const bookingOnly = products.filter((p) => p.allow_booking && !p.allow_order);
  const orderOnly = products.filter((p) => p.allow_order && !p.allow_booking);
  const either = products.filter((p) => p.allow_booking && p.allow_order);
  if (bookingOnly.length) {
    groups.push(
      [
        `กลุ่ม "ต้องเอารถเข้าร้าน" (ลิงก์: ${LIFF_BOOKING_URL}):`,
        ...bookingOnly.map(line),
      ].join("\n"),
    );
  }
  if (orderOnly.length) {
    groups.push(
      [
        `กลุ่ม "สั่งผลิตได้เลยไม่ต้องเข้าร้าน" (ลิงก์: ${CUSTOMER_ORDER_URL}):`,
        ...orderOnly.map(line),
      ].join("\n"),
    );
  }
  if (either.length) {
    groups.push(['กลุ่ม "จองคิวหรือสั่งผลิตก็ได้":', ...either.map(line)].join("\n"));
  }
  return [
    "ราคาจากรายการนี้เท่านั้น ห้ามเดาราคาสินค้าที่ไม่อยู่ในนี้ ถ้าสินค้าอยู่คนละกลุ่มต้องให้ลิงก์ของแต่ละกลุ่มแยกกัน:",
    ...groups,
  ].join("\n\n");
}

function formatQueueDensity(queueDays: QueueDay[]): string {
  if (queueDays.length === 0) return "ไม่มีข้อมูลคิวช่วงนี้";
  const overCount = queueDays.filter((d) => d.is_over_capacity).length;
  const lines = queueDays.map((d) => {
    const label = new Date(`${d.work_date}T00:00:00`).toLocaleDateString(
      "th-TH",
      { day: "numeric", month: "short" },
    );
    return `- ${label}: ${
      d.is_over_capacity ? "งานเกินกำลังผลิตปกติ (คิวแน่น)" : "ยังไม่เกินกำลังผลิตปกติ"
    }`;
  });
  return [
    `สถานะคิว ${queueDays.length} วันข้างหน้า:`,
    ...lines,
    `สรุป: ${overCount}/${queueDays.length} วันคิวแน่น`,
  ].join("\n");
}

const STATIC_LINE_AGENT_TOOLS: ToolDef[] = [
  {
    type: "function",
    function: {
      name: "search_products",
      description:
        "ดึงสินค้าและราคาอุปกรณ์มอเตอร์ไซค์ทุกชิ้นของรุ่นรถหนึ่งรุ่น เรียกเมื่อลูกค้าถามราคา/รุ่น/มีของไหม ถ้าลูกค้ายังไม่บอกรุ่นรถ หรือบอกชื่อไม่ครบจนตรงได้หลายรุ่น (เช่น ชื่อตระกูลที่ไม่บอกซีซี) ให้ถามกลับก่อน ห้ามเดา",
      parameters: {
        type: "object",
        properties: {
          model: {
            type: "string",
            description:
              'id รุ่นรถ เลือกจากรายชื่อนี้เท่านั้น (id: ชื่อเรียก) ถ้ารุ่นของลูกค้าไม่อยู่ในรายชื่อหรือไม่แน่ใจ ให้ใส่ "none" ห้ามเลือกรุ่นใกล้เคียง',
          },
        },
        required: ["model"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_order_status",
      description:
        "ตรวจ order/booking ของ LINE user ปัจจุบัน และใช้ผลจาก tool นี้เป็น authoritative source สำหรับชื่อลูกค้า รถ/รุ่น รายการงาน สถานะ วันกำหนดส่ง/วันนัด และสถานะมัดจำ/การชำระเงิน เมื่อกำลังจะกล่าวถึงข้อมูลเหล่านี้ต้องเรียก tool นี้ใน turn ปัจจุบันก่อน โดยเฉพาะเรื่องมัดจำ/ชำระเงินห้ามใช้ความจำจากประวัติแชท ระบบรู้ตัวตนจาก LINE อยู่แล้ว ไม่ต้องมี phone ก็เรียกได้ ใส่ phone เฉพาะตอนที่ลูกค้าพิมพ์เบอร์มาในแชท",
      parameters: {
        type: "object",
        properties: {
          phone: {
            type: "string",
            description: "เบอร์โทรลูกค้าถ้าพิมพ์มาในแชท (10 หลัก)",
          },
        },
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "check_queue",
      description:
        "ดูว่าคิวงานผลิตช่วง 7 วันข้างหน้าแน่นแค่ไหน เรียกเมื่อลูกค้าถามว่าตอนนี้คิวยาวไหม/รับงานเพิ่มได้ไหม/สั่งตอนนี้เสร็จเมื่อไหร่",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
];

export function buildLineAgentTools(
  catalog: CatalogProduct[] | null,
): ToolDef[] {
  const tools = structuredClone(STATIC_LINE_AGENT_TOOLS);
  const search = tools.find((tool) => tool.function.name === "search_products");
  if (!search) throw new Error("search_products tool is missing");
  const properties = search.function.parameters.properties as Record<
    string,
    { description: string }
  >;
  const aliases = new Map<string, Set<string>>();
  for (const product of catalog ?? []) {
    if (!product.model) continue;
    let names = aliases.get(product.model);
    if (!names) aliases.set(product.model, names = new Set());
    for (const value of [product.search_tags, product.aliases]) {
      for (
        const name of (value ?? "").split(",").map((part) => part.trim())
          .filter((part) => part.length > 1)
      ) {
        names.add(name);
      }
    }
  }
  const list = [...aliases.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([model, names]) => `${model}: ${[...names].join(" / ")}`);
  properties.model.description += list.length
    ? `\n${list.join("\n")}`
    : "\n(ไม่มีรุ่นในรายการ)";
  return tools;
}

// Bind the tools to one customer's request. Returns a runner the agent loop calls per tool_call.
export function makeLineAgentRunner(
  supabase: ReturnType<typeof createServiceClient>,
  lineUid: string,
  catalog: CatalogProduct[] | null,
): ToolRunner {
  return async (name, args) => {
    switch (name) {
      case "search_products": {
        if (!catalog) return "ค้นหาสินค้าไม่สำเร็จ";
        const model = typeof args.model === "string" ? args.model : "";
        if (model === "none" || !model) {
          return "รุ่นนี้ไม่มีในระบบหรือระบุรุ่นไม่ได้ ชื่อกำกวมให้ถามกลับก่อน; ถ้าระบุชัดแต่ไม่มี ให้บอกลูกค้าว่าไม่มีในระบบ ห้ามเสนอราคา/สินค้ารุ่นอื่น ทีมงานยืนยันราคาและต้องเข้าร้านไหม ส่งลิงก์ได้เฉพาะเมื่อเจตนาจอง/สั่งซื้อชัด";
        }
        const matches = catalog.filter((product) => product.model === model)
          .sort((a, b) => a.id.localeCompare(b.id));
        if (!matches.length) {
          return "รุ่นนี้ไม่มีในระบบหรือระบุรุ่นไม่ได้ ชื่อกำกวมให้ถามกลับก่อน; ถ้าระบุชัดแต่ไม่มี ให้บอกลูกค้าว่าไม่มีในระบบ ห้ามเสนอราคา/สินค้ารุ่นอื่น ทีมงานยืนยันราคาและต้องเข้าร้านไหม ส่งลิงก์ได้เฉพาะเมื่อเจตนาจอง/สั่งซื้อชัด";
        }
        return formatProducts(matches);
      }
      case "get_order_status": {
        const phone = typeof args.phone === "string"
          ? args.phone.replace(/[-\s]/g, "").match(/0\d{8,9}/)?.[0] ?? null
          : null;
        return await getCustomerContext(supabase, lineUid, phone);
      }
      case "check_queue": {
        const { data, error } = await supabase.rpc(
          "get_upcoming_queue_density",
          { from_date: dateOnlyInBangkok(), days: 7 },
        );
        if (error) {
          console.error("[line-agent] check_queue failed", error);
          return "ดูสถานะคิวไม่สำเร็จ";
        }
        return formatQueueDensity((data ?? []) as QueueDay[]);
      }
      default:
        return `ไม่รู้จัก tool: ${name}`;
    }
  };
}

export async function prepareLineAgent(
  supabase: ReturnType<typeof createServiceClient>,
  lineUid: string,
): Promise<{ tools: ToolDef[]; runTool: ToolRunner }> {
  let catalog: CatalogProduct[] | null;
  try {
    catalog = await loadProductCatalog(supabase);
  } catch (error) {
    console.error("[line-agent] product catalog load failed", error);
    catalog = null;
  }
  return {
    tools: buildLineAgentTools(catalog),
    runTool: makeLineAgentRunner(supabase, lineUid, catalog),
  };
}
