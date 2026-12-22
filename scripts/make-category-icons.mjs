/**
 * Writes src/constants/category-icons.json: every icon a category or an account
 * may wear, in the groups and order the picker shows them.
 *
 *   npm i --no-save @mdi/svg@7.4.47 && node scripts/make-category-icons.mjs
 *
 * CHOSEN BY HAND from Material Design Icons (pictogrammers.com, Apache 2.0).
 * The whole set is 7,400 icons and 2.5MB, nearly all arrows, logos and file
 * types. To add one, write a line below and run this again.
 *
 * A line is `name: extra search words`, or `name = label: words` where the set's
 * own name is not what a person would call it. The words of the name count already, so
 * only synonyms are written. `*name` is one of Peace's own glyphs, drawn in
 * src/components/icon.tsx. A slug is stored in people's ledgers, so NEVER
 * rename or remove one that has shipped; the `m-` keeps these clear of ours.
 */
import { readFileSync, writeFileSync } from 'node:fs';

const GROUPS = {
  'Food & drink': `
*food: restaurant eat dining meal lunch dinner
*cart: groceries supermarket shopping
*cup: coffee cafe tea hot drink
hamburger: burger fast food takeaway
pizza: takeaway fast food
french-fries: chips fast food
food-hot-dog: sausage fast food
taco: mexican
noodles: pasta asian ramen koshari
rice: bowl asian
pasta: italian spaghetti
bowl-mix: salad healthy
food-steak: meat butcher beef
food-drumstick: chicken poultry meat
fish: seafood
egg-fried: breakfast
bread-slice: bakery toast
baguette: bakery bread
food-croissant: bakery breakfast pastry
cheese: dairy deli
food-apple: fruit healthy
fruit-watermelon: fruit
fruit-citrus: fruit orange lemon juice
fruit-grapes: fruit
carrot: vegetables greens
corn: vegetables
chili-hot: spices pepper
cupcake: dessert sweets
cake-variant: birthday dessert bakery
cookie: biscuit snack sweets
candy: sweets snack
ice-cream: dessert gelato
popcorn: snack cinema
coffee-to-go: takeaway cafe latte
coffee-maker: espresso machine cafe
tea: hot drink
cup-water: drink
bottle-soda-classic: soft drink cola juice
glass-cocktail: bar drinks night out
glass-wine: alcohol bar
beer: alcohol bar pub
food-takeout-box: delivery takeaway
pot-steam: cooking kitchen home cooked
grill: bbq barbecue
`,
  'Plants & garden': `
*pothos: plant leaf houseplant garden gardening ivy green peace
sprout: seedling plant garden grow
*plant: garden nature houseplant
*flower: beauty florist garden
flower-tulip: florist bouquet garden
watering-can: garden plants
shovel: garden digging tools
rake: garden tools
wheel-barrow: garden yard
seed: garden planting
leaf: nature eco plant
clover: luck
cactus: succulent plant desert
tree: nature park
pine-tree: forest christmas
palm-tree: beach holiday
forest: trees nature
grass: lawn yard
mower = lawn mower: lawn grass yard
greenhouse: garden plants
compost: garden soil
mushroom: nature
barley: wheat grain farm
tractor: farm agriculture
bee: honey garden
butterfly: nature
ladybug: insect garden
`,
  'Home & bills': `
*house: home rent mortgage
*bolt: electricity power energy
*water: utilities bill
*wifi: internet broadband
*key: rent rental
fire: gas heating
lightbulb: electricity light power
sofa: furniture living room
bed: furniture bedroom hotel sleep
bunk-bed: kids room furniture
chair-rolling: office furniture desk
table-furniture: dining furniture
wardrobe: furniture closet
lamp: light furniture
bathtub: bathroom
shower: bathroom
toilet: bathroom plumbing
faucet: plumbing tap water plumber
washing-machine: laundry appliance
tumble-dryer: laundry appliance
iron: laundry ironing clothes
fridge: refrigerator kitchen appliance
stove: oven kitchen cooking
microwave: kitchen appliance
dishwasher: kitchen appliance
air-conditioner: ac cooling
radiator: heating heat
fan: cooling
vacuum: cleaning hoover
broom: cleaning cleaner
spray-bottle: cleaning supplies
trash-can = rubbish bin: rubbish waste garbage bin
home-city: building rent apartment compound
office-building: apartment rent work
door: entrance
garage: parking
cctv: security camera
doorbell: smart home
router-wireless: internet modem broadband
solar-power: energy electricity panel
mailbox: post mail
`,
  'Repairs & tools': `
wrench: repair maintenance fix
hammer: repair diy
hammer-screwdriver: repair diy maintenance
screwdriver: repair diy
toolbox: repair maintenance handyman
saw-blade: carpentry wood
ladder: diy
format-paint: painting decorating renovation
ruler-square: measure renovation
hard-hat: construction building
excavator: construction
truck-flatbed: moving delivery
`,
  Transport: `
*car: vehicle driving
*fuel: petrol gas station benzene
*bus: transit commute
*taxi: cab uber careem ride
*truck: delivery moving shipping
car-side: vehicle driving
car-wrench: mechanic repair service maintenance
car-wash: cleaning
car-key: rental lease
car-battery: repair
oil: engine service
tire: wheel tyre repair
ev-station: electric charging
parking: garage
highway: toll road
boom-gate: toll parking
traffic-light: fine ticket road
train: rail commute
subway-variant: metro underground commute
tram: rail commute
bicycle: bike cycling
motorbike: motorcycle bike
moped: scooter delivery
scooter: kick
rickshaw: tuktuk toktok
ferry: boat ship
sail-boat: boat sailing
walk: walking
`,
  Travel: `
*plane: flight airport trip
airplane-takeoff: flight airport trip
bag-suitcase: luggage trip holiday vacation
passport: visa trip documents
beach: holiday vacation sea summer
umbrella-beach: holiday vacation sea summer
island: holiday vacation
tent: camping outdoors
campfire: camping outdoors
hiking: outdoors mountain
image-filter-hdr = mountains: mountain nature outdoors
compass: navigation explore
map-marker: place location
earth: world abroad international
eiffel-tower: paris europe city
pyramid: egypt history
castle: history sightseeing
ferris-wheel: amusement park fun
pool: swimming hotel
camera: photography photos
`,
  Shopping: `
*bag: shopping purchases
*tag: sale price
*ticket: event entry
basket: groceries market
store: shop market
storefront: shop market corner
package-variant-closed = parcel: delivery parcel online order
truck-delivery: shipping order courier
sale: discount offer
wallet-giftcard: voucher gift card
cash-register: shop checkout
`,
  'Clothes & beauty': `
*shirt: clothes clothing
*scissors: haircut barber hairdresser salon
hanger: clothes clothing laundry
shoe-sneaker: shoes trainers footwear
shoe-heel: shoes footwear
shoe-formal: shoes footwear
hat-fedora: accessories
tie: suit formal work
sunglasses: accessories summer
glasses: optician eyewear eyes
watch: accessories jewellery
necklace: jewellery jewelry
ring: jewellery jewelry wedding engagement
diamond-stone: jewellery jewelry luxury
purse: handbag bag
lipstick: makeup cosmetics beauty
hair-dryer: hairdresser salon hair
razor-double-edge: shaving barber
mirror: beauty
spray: perfume deodorant
lotion: skincare cream
`,
  Health: `
*heart: health love wellness
*shield: insurance protection
hospital-box: clinic emergency
stethoscope: doctor clinic checkup
doctor: clinic physician
pill: medicine pharmacy medication
medical-bag: first aid doctor clinic
tooth: dentist dental teeth
toothbrush-paste: dental hygiene
eye: optician vision
needle: vaccine injection
test-tube: lab analysis blood
heart-pulse: cardiology heartbeat
brain: therapy mental psychology
bandage: first aid injury
ambulance: emergency
human-pregnant = pregnancy: pregnancy maternity
human-wheelchair = wheelchair: disability accessibility
spa: massage relaxation wellness
meditation: mindfulness yoga
sleep: rest
smoking: cigarettes tobacco
`,
  'Sport & fitness': `
*dumbbell: gym fitness workout
run: running jogging marathon
weight-lifter: gym fitness workout
yoga: fitness stretching
swim: swimming pool
soccer: football ball
basketball: ball
tennis: racket padel squash
volleyball: ball
table-tennis: ping pong
golf: club
boxing-glove: martial arts
karate: martial arts judo
ski: winter snow
skateboard: skating
roller-skate: skating
bowling: game
hook = fishing: fish hook
horse: riding equestrian
trophy: award prize win
medal: award prize
whistle: coach referee
`,
  'Family & pets': `
*bottle: baby milk infant
*paw: pets animal vet
baby-carriage: stroller infant newborn
baby-face-outline: infant newborn child
human-male-female-child = family: family parents kids
human-child = child: kids son daughter
human-male-boy = father and son: father son family
human-female-girl = mother and daughter: mother daughter family
teddy-bear: toys kids nursery
toy-brick: toys kids lego
account-group = friends: friends people family club
human-cane = grandparent: grandparents elderly parents
dog: pet
cat: pet
bird: pet parrot
fishbowl: pet aquarium
rabbit: pet
bone: dog treats pet food
cow: farm
duck: farm
`,
  'Work & education': `
*briefcase: work job business salary
*book: reading library education
*calendar: subscription monthly
*clock: time overtime
laptop: computer work freelance
printer: office
pencil: stationery writing
pen: stationery writing
notebook: stationery
school: graduation university college education
bag-personal = backpack: backpack school
bus-school: transport kids
calculator: accounting math
microscope: science lab
flask: science chemistry
translate: language course lessons
presentation: course training meeting
certificate: course diploma
gavel: legal law court lawyer
file-document: paperwork documents government
fountain-pen-tip: signature contract notary
email: post mail
handshake: business deal partner
factory: industry
`,
  'Money & savings': `
*wallet: money pocket
*cash: money notes
*bank: savings account
*receipt: bill invoice
*percent: interest fees discount
*transfer: exchange send
*refresh: refund recurring installments
credit-card: visa mastercard debit
credit-card-multiple: cards debit
piggy-bank: savings save fund
safe: savings vault emergency fund
hand-coin: loan charity tip allowance
cash-multiple: salary income pay
gold: investment savings bullion
chart-line: investment stocks trading
chart-pie: investment portfolio
trending-up = growth: growth profit investment
finance: stocks investment
currency-btc = bitcoin: crypto
scale-balance: tax legal
abacus: accounting
cash-refund: refund cashback return
lifebuoy: emergency fund help
target: goal savings
umbrella: insurance rainy day fund
treasure-chest: savings
`,
  'Fun & tech': `
*film: cinema movies entertainment
*music: songs concert streaming
*game: gaming video console
*phone: mobile bill call
television: tv streaming
movie-open: cinema film
theater: drama play show
headphones: audio music
speaker: audio music
microphone-variant: karaoke podcast
guitar-acoustic: music instrument
piano: music instrument lessons
violin: music instrument
palette: art painting hobby
brush: art painting hobby
puzzle: hobby toys
chess-knight: board game
dice-multiple: board game
cards-playing: board game
book-open-variant: reading novel
bookshelf: library reading
newspaper-variant: magazine subscription news
cellphone: mobile phone
tablet: ipad device
desktop-tower-monitor: computer pc
mouse: computer accessories
harddisk: storage backup
cloud: storage subscription hosting
apps: software subscription
robot: ai software automation
drone: hobby
rocket-launch: startup side project
`,
  'Gifts & occasions': `
*gift: present birthday
party-popper: celebration birthday event
balloon: birthday party
cake-layered: birthday wedding party
firework: new year celebration
heart-multiple: love date valentine
sheep: eid sacrifice adha
star-crescent: ramadan eid islam
string-lights: decoration christmas ramadan
snowman: christmas winter
candle: memorial
flower-poppy: remembrance florist
`,
  'Faith & giving': `
*church: christian donation tithe
mosque: islam donation prayer
synagogue: jewish prayer donation
temple-hindu: prayer donation
temple-buddhist: prayer donation
charity: donation giving zakat sadaqa
hand-heart: donation charity volunteer care
hands-pray: prayer religion
`,
  Other: `
*dots: other misc miscellaneous general
*star: favourite bonus special
*sun: summer weather day
weather-night = moon: moon night
snowflake: winter cold
weather-rainy = rain: rain
flag: country goal
crown: luxury premium
lock: security password
recycle: environment eco
emoticon-happy: smile treats me
ghost: halloween mystery
help-circle: unknown question
infinity: subscription lifetime
`,
};

/**
 * The pothos leaf off the app icon (scripts/make-icons.mjs), as ONE filled
 * shape: the vein is wound the other way round, which makes it a hole, and the
 * stalk is an outline rather than a stroke. Both are fatter than on the icon,
 * because here the whole leaf is 19 pixels.
 */
function pothos() {
  const angle = (-42 * Math.PI) / 180;
  const scale = 0.0755;
  const at = (x, y) => {
    const px = (x * Math.cos(angle) - y * Math.sin(angle)) * scale + 10.95;
    const py = (x * Math.sin(angle) + y * Math.cos(angle)) * scale + 11.55;
    return `${+px.toFixed(2)} ${+py.toFixed(2)}`;
  };
  const draw = (parts) =>
    parts
      .map(([op, ...n]) => {
        const points = [];
        for (let i = 0; i < n.length; i += 2) points.push(at(n[i], n[i + 1]));
        return op + points.join(' ');
      })
      .join('') + 'z';

  const outline = [
    ['M', 0, -76],
    ['C', 18, -110, 66, -122, 100, -102],
    ['C', 138, -78, 136, -14, 112, 36],
    ['C', 88, 86, 44, 122, 0, 164],
    ['C', -44, 122, -88, 86, -112, 36],
    ['C', -136, -14, -138, -78, -100, -102],
    ['C', -66, -122, -18, -110, 0, -76],
  ];
  const vein = [
    ['M', -12, -42],
    ['C', -9, 10, -7, 50, 0, 108],
    ['C', 9, 50, 13, 10, 12, -42],
  ];
  const stalk = [
    ['M', -14, -62],
    ['C', -17, -98, -28, -122, -46, -146],
    ['L', -22, -162],
    ['C', 0, -136, 12, -106, 14, -62],
  ];
  return draw(outline) + draw(vein) + draw(stalk);
}

const svg = (name) => {
  const file = readFileSync(`node_modules/@mdi/svg/svg/${name}.svg`, 'utf8');
  return file.match(/ d="([^"]+)"/)[1];
};

const missing = [];
const groups = Object.entries(GROUPS).map(([name, lines]) => ({
  name,
  icons: lines
    .trim()
    .split('\n')
    .map((line) => {
      const [left, extra = ''] = line.split(':');
      const [head, said] = left.split(' = ');
      const own = head.startsWith('*');
      const base = own ? head.slice(1) : head;
      const label = said ?? base.replace(/-(variant|classic|outline|closed)/g, '').replace(/-/g, ' ');
      const icon = { slug: own ? base : `m-${base}`, label, words: extra.trim() };
      if (base === 'pothos') return { ...icon, d: pothos() };
      if (own) return icon;
      try {
        return { ...icon, d: svg(base) };
      } catch {
        missing.push(base);
        return icon;
      }
    }),
}));

if (missing.length > 0) throw new Error(`Not in Material Design Icons: ${missing.join(', ')}`);

const out = 'src/constants/category-icons.json';
writeFileSync(out, `${JSON.stringify(groups, null, 1)}\n`);
console.log(`${out}: ${groups.flatMap((g) => g.icons).length} icons`);
