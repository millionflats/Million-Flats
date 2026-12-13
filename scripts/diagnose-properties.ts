import { PrismaClient } from '@prisma/client'

const prisma = new PrismaClient()

async function main() {
  console.log('=== DIAGNOSING PROPERTY PUBLICATION PIPELINE ===\n')

  // 1. Total ManualProperty count
  const total = await prisma.manualProperty.count()
  console.log(`1. Total ManualProperty records: ${total}`)

  // 2. Count by status
  const statusCounts = await prisma.manualProperty.groupBy({
    by: ['status'],
    _count: { status: true },
    orderBy: { _count: { status: 'desc' } },
  })
  console.log('\n2. Count by status:')
  statusCounts.forEach(s => console.log(`   ${s.status}: ${s._count.status}`))

  // 3. Count by sourceType
  const sourceTypeCounts = await prisma.manualProperty.groupBy({
    by: ['sourceType'],
    _count: { sourceType: true },
  })
  console.log('\n3. Count by sourceType:')
  sourceTypeCounts.forEach(s => console.log(`   ${s.sourceType}: ${s._count.sourceType}`))

  // 4. PUBLISHED + archivedAt null (admin "active")
  const adminActive = await prisma.manualProperty.count({
    where: { status: 'PUBLISHED', archivedAt: null },
  })
  console.log(`\n4. Admin "Active" (PUBLISHED + archivedAt null): ${adminActive}`)

  // 5. Public eligibility: PUBLISHED + archivedAt null + (MANUAL with agent check OR REELLY)
  const manualWithAgent = await prisma.manualProperty.count({
    where: {
      status: 'PUBLISHED',
      archivedAt: null,
      sourceType: 'MANUAL',
      agent: { approved: true, user: { status: 'ACTIVE' } },
    },
  })
  console.log(`\n5a. MANUAL properties with approved agent + ACTIVE user: ${manualWithAgent}`)

  const reellyProps = await prisma.manualProperty.count({
    where: {
      status: 'PUBLISHED',
      archivedAt: null,
      sourceType: 'REELLY',
    },
  })
  console.log(`5b. REELLY properties (no agent check): ${reellyProps}`)

  const totalPublicEligible = manualWithAgent + reellyProps
  console.log(`5c. TOTAL PUBLIC ELIGIBLE: ${totalPublicEligible}`)

  // 6. Check agents for MANUAL properties
  const manualPropsWithAgents = await prisma.manualProperty.findMany({
    where: {
      status: 'PUBLISHED',
      archivedAt: null,
      sourceType: 'MANUAL',
    },
    select: {
      id: true,
      title: true,
      agentId: true,
      agent: {
        select: {
          id: true,
          approved: true,
          status: true,
          user: { select: { id: true, status: true, email: true, name: true } },
        },
      },
    },
    take: 20,
  })
  console.log('\n6. Sample MANUAL PUBLISHED properties with agent info:')
  manualPropsWithAgents.forEach(p => {
    const agent = p.agent
    console.log(`   ${p.id.substring(0,8)}... "${p.title}" - Agent: ${agent?.approved ? 'APPROVED' : 'NOT APPROVED'}, User: ${agent?.user?.status || 'N/A'}, Agent Status: ${agent?.status || 'N/A'}`)
  })

  // 7. Check by countryCode
  const countryCounts = await prisma.manualProperty.groupBy({
    by: ['countryCode'],
    where: { status: 'PUBLISHED', archivedAt: null },
    _count: { countryCode: true },
  })
  console.log('\n7. PUBLISHED + archivedAt null by countryCode:')
  countryCounts.forEach(c => console.log(`   ${c.countryCode}: ${c._count.countryCode}`))

  // 8. Check by intent
  const intentCounts = await prisma.manualProperty.groupBy({
    by: ['intent'],
    where: { status: 'PUBLISHED', archivedAt: null },
    _count: { intent: true },
  })
  console.log('\n8. PUBLISHED + archivedAt null by intent:')
  intentCounts.forEach(i => console.log(`   ${i.intent}: ${i._count.intent}`))

  // 9. Check city values
  const citySamples = await prisma.manualProperty.findMany({
    where: { status: 'PUBLISHED', archivedAt: null },
    select: { city: true, countryCode: true },
    distinct: ['city'],
    take: 20,
  })
  console.log('\n9. Sample cities in PUBLISHED properties:')
  citySamples.forEach(c => console.log(`   ${c.city} (${c.countryCode})`))

  // 10. Check the specific example slug property
  const exampleSlug = '1-bhk-flat-for-sale-in-purva-clermont-chembur-316-sq-ft-f75c8036-be0b-4d6f-a15d-b169d62a7caf'
  const uuid = exampleSlug.match(/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/)?.[1]
  console.log(`\n10. Example slug UUID: ${uuid}`)

  if (uuid) {
    const exampleProp = await prisma.manualProperty.findUnique({
      where: { id: uuid },
      include: { agent: { include: { user: true } } },
    })
    if (exampleProp) {
      console.log(`   Found: "${exampleProp.title}"`)
      console.log(`   Status: ${exampleProp.status}`)
      console.log(`   Intent: ${exampleProp.intent}`)
      console.log(`   Country: ${exampleProp.countryCode}`)
      console.log(`   City: ${exampleProp.city}`)
      console.log(`   SourceType: ${exampleProp.sourceType}`)
      console.log(`   ArchivedAt: ${exampleProp.archivedAt}`)
      console.log(`   Agent Approved: ${exampleProp.agent?.approved}`)
      console.log(`   Agent Status: ${exampleProp.agent?.status}`)
      console.log(`   User Status: ${exampleProp.agent?.user?.status}`)
      console.log(`   User Email: ${exampleProp.agent?.user?.email}`)
    } else {
      console.log(`   NOT FOUND in database!`)
    }
  }

  // 11. Check canonical City table
  const cityCount = await prisma.city.count()
  console.log(`\n11. Canonical City table count: ${cityCount}`)
  const citySamples2 = await prisma.city.findMany({ take: 10, select: { name: true, countryCode: true } })
  console.log('   Sample cities:')
  citySamples2.forEach(c => console.log(`   ${c.name} (${c.countryCode})`))

  // 12. Check properties with unknown/ambiguous city resolution
  // This simulates what happens when user searches for a city not in canonical table
  console.log('\n12. Testing city resolution for "Mumbai" (INDIA):')
  const mumbaiCities = await prisma.city.findMany({
    where: { name: { equals: 'Mumbai', mode: 'insensitive' }, countryCode: 'INDIA' },
    select: { id: true, name: true, countryCode: true },
  })
  console.log(`   Canonical cities matching "Mumbai" (INDIA): ${mumbaiCities.length}`)
  mumbaiCities.forEach(c => console.log(`   - ${c.name} (${c.countryCode}) [${c.id}]`))

  // 13. Check properties in Mumbai
  const mumbaiProps = await prisma.manualProperty.count({
    where: {
      status: 'PUBLISHED',
      archivedAt: null,
      city: { equals: 'Mumbai', mode: 'insensitive' },
      countryCode: 'INDIA',
    },
  })
  console.log(`   PUBLISHED properties in Mumbai (INDIA): ${mumbaiProps}`)

  await prisma.$disconnect()
}

main().catch(async (e) => {
  console.error(e)
  await prisma.$disconnect()
  process.exit(1)
})