import { config } from "dotenv";
config({ path: ".env.local" });

import { asc, count, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";
import { products, stockMovements, stores } from "./schema";
import {
  buildAccessCodeHint,
  hashAccessCode,
  verifyAccessCode,
} from "../lib/access-code";

interface SeedProduct {
  barcode: string | null;
  name: string;
  costNet: number;
  salePriceGross: number;
  stock: number;
  minStock: number;
}

const INITIAL_PRODUCTS: SeedProduct[] = [
  {
    barcode: "7801610001622",
    name: "Coca-Cola Original 1.5L",
    costNet: 1180,
    salePriceGross: 1990,
    stock: 24,
    minStock: 6,
  },
  {
    barcode: "7801620004125",
    name: "Bebida Bilz 1.5L",
    costNet: 1050,
    salePriceGross: 1790,
    stock: 18,
    minStock: 6,
  },
  {
    barcode: "7802900001014",
    name: "Leche Entera Soprole 1L",
    costNet: 890,
    salePriceGross: 1390,
    stock: 20,
    minStock: 8,
  },
  {
    barcode: "7804200001015",
    name: "Arroz Grado 2 Miraflores 1kg",
    costNet: 1150,
    salePriceGross: 1890,
    stock: 30,
    minStock: 8,
  },
  {
    barcode: "7804650002011",
    name: "Aceite Vegetal Belmont 1L",
    costNet: 1450,
    salePriceGross: 2390,
    stock: 16,
    minStock: 5,
  },
  {
    barcode: "7804100003019",
    name: "Azúcar Granulada Iansa 1kg",
    costNet: 920,
    salePriceGross: 1490,
    stock: 25,
    minStock: 8,
  },
  {
    barcode: "7804320005014",
    name: "Tallarines Lucchetti N°77 400g",
    costNet: 650,
    salePriceGross: 1090,
    stock: 35,
    minStock: 10,
  },
  {
    barcode: "7802200007016",
    name: "Café Nescafé Tradición 170g",
    costNet: 3890,
    salePriceGross: 5990,
    stock: 10,
    minStock: 3,
  },
  {
    barcode: "7802230008124",
    name: "Galletas Tritón Vainilla 126g",
    costNet: 590,
    salePriceGross: 990,
    stock: 28,
    minStock: 8,
  },
  {
    barcode: "7805000009012",
    name: "Detergente Omo Matic 800g",
    costNet: 2100,
    salePriceGross: 3490,
    stock: 12,
    minStock: 4,
  },
  {
    barcode: null,
    name: "Pan Hallulla (Unidad)",
    costNet: 130,
    salePriceGross: 250,
    stock: 60,
    minStock: 15,
  },
  {
    barcode: null,
    name: "Pan Marraqueta (Unidad)",
    costNet: 140,
    salePriceGross: 280,
    stock: 50,
    minStock: 15,
  },
];

async function runSeed() {
  const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!url) {
    throw new Error("Missing DATABASE_URL_UNPOOLED or DATABASE_URL in .env.local");
  }

  const pool = new Pool({ connectionString: url });
  const db = drizzle(pool, { schema });

  try {
    const storeName =
      process.env.NEXT_PUBLIC_STORE_NAME?.trim() || "Mi Almacén";

    await db.transaction(async (tx) => {
      const existingStores = await tx
        .select()
        .from(stores)
        .orderBy(asc(stores.createdAt))
        .limit(1);

      let store = existingStores[0];
      if (!store) {
        const hashedPruebas = hashAccessCode("pruebas2026");
        const [created] = await tx
          .insert(stores)
          .values({
            name: storeName,
            accessCodeHash: hashedPruebas.hash,
            accessCodeHint: hashedPruebas.hint,
            rut: "76.123.456-7",
            primaryColor: "#10b981",
            taxRate: 19,
            isActive: true,
          })
          .returning();
        store = created;
        console.log(
          `Tienda de pruebas creada: "${store.name}" (hint: ${store.accessCodeHint})`
        );
      } else {
        console.log(
          `Tienda de pruebas verificada: "${store.name}" (hint: ${store.accessCodeHint}, id: ${store.id})`
        );
      }

      // Segunda tienda limpia para negocio real (inventario vacío)
      const veguitasHint = buildAccessCodeHint("veguitas2026");
      const sameHintRows = await tx
        .select()
        .from(stores)
        .where(eq(stores.accessCodeHint, veguitasHint));
      const existingVeguitas = sameHintRows.find((s) =>
        verifyAccessCode("veguitas2026", s.accessCodeHash)
      );

      if (!existingVeguitas && existingStores.length < 2) {
        const hashedVeguitas = hashAccessCode("veguitas2026");
        const [veguitas] = await tx
          .insert(stores)
          .values({
            name: "Nuevo Almacén",
            accessCodeHash: hashedVeguitas.hash,
            accessCodeHint: hashedVeguitas.hint,
            primaryColor: "#10b981",
            ticketFooter: "¡Gracias por su compra!",
            ticketWidthMm: 80,
            taxRate: 19,
            isActive: true,
          })
          .returning();
        console.log(
          `Segunda tienda limpia creada: "${veguitas.name}" (hint: ${veguitas.accessCodeHint}, id: ${veguitas.id}) — inventario vacío.`
        );
      } else if (existingVeguitas) {
        console.log(
          `Segunda tienda existente: "${existingVeguitas.name}" (hint: ${existingVeguitas.accessCodeHint}, id: ${existingVeguitas.id})`
        );
      }

      const [existingCount] = await tx
        .select({ total: count() })
        .from(products)
        .where(eq(products.storeId, store.id));

      if ((existingCount?.total ?? 0) === 0) {
        for (const item of INITIAL_PRODUCTS) {
          const [inserted] = await tx
            .insert(products)
            .values({
              storeId: store.id,
              barcode: item.barcode,
              name: item.name,
              costNet: item.costNet,
              salePriceGross: item.salePriceGross,
              stock: item.stock,
              minStock: item.minStock,
              isActive: true,
            })
            .returning();

          if (inserted.stock > 0) {
            await tx.insert(stockMovements).values({
              storeId: store.id,
              productId: inserted.id,
              movementType: "initial",
              quantityDelta: inserted.stock,
              stockAfter: inserted.stock,
              unitCostNet: inserted.costNet,
              referenceType: "seed",
              note: "Stock inicial semilla Fase 1",
            });
          }
        }
        console.log(
          `Catálogo semilla insertado: ${INITIAL_PRODUCTS.length} productos con kardex inicial.`
        );
      } else {
        console.log(
          `Catálogo ya contiene ${existingCount.total} productos; seed de productos omitido (idempotente).`
        );
      }
    });
  } finally {
    await pool.end();
  }
}

runSeed()
  .then(() => {
    console.log("Seed completado exitosamente.");
    process.exit(0);
  })
  .catch((error) => {
    console.error("Error ejecutando seed:", error);
    process.exit(1);
  });
