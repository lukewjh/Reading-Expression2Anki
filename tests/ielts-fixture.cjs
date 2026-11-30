const paragraphs = [
  "In 2018, the town of Moorfen turned a vacant rail yard into a public garden. Residents built raised beds out of untreated timber so they could grow food without disturbing the ground underneath. A nearby school helped collect rainwater, and the local council took responsibility for testing the soil twice a year.",
  "The plots are shared by four neighbourhood groups rather than individual households. In the first spring, students measured how often pollinators landed on five varieties of flowers. They set their observations aside on rainy days to avoid comparing measurements under very different conditions. The records were later used to decide which flowers to plant along the paths.",
  "Maintaining the garden is the most difficult part of the project, the author argues. A volunteer rota helps, but a shortage of summer volunteers leaves several tasks unfinished. The author considers shade more important than ornamental planting because the garden is frequently used by older residents who need somewhere cool to rest.",
  "The garden relies on rainwater stored in two large tanks. The original plan mentioned a third tank, but this was never installed. By tracking the water level every week, gardeners discovered that watering shortly before sunset kept the beds damp for longer. They also use straw mulch to reduce moisture loss."
];

function question(prompt, answers, paragraph, quote, extra = {}) {
  return {
    prompt, answers, evidence: quote ? [{ paragraph, quote }] : [],
    explanation: "根据原文中的信息判断这道题。",
    ...extra
  };
}

function fixturePractice() {
  return { groups: [
    { type: "facts", items: [
      question("The garden was established on land previously used for rail transport.", ["True"], 1, "a vacant rail yard"),
      question("Individual families have their own plots.", ["False"], 2, "four neighbourhood groups rather than individual households"),
      question("The volunteers are given free meals in summer.", ["Not Given"], null, null),
      question("All three tanks in the original plan were installed.", ["False"], 4, "a third tank, but this was never installed")
    ] },
    {
      type: "headings",
      options: ["Keeping the project going", "Decisions based on a study", "How the garden started", "Making the most of rainwater", "Funding a new school"],
      items: [
        question("", ["iii"], 1, "turned a vacant rail yard into a public garden", { paragraph: 1 }),
        question("", ["ii"], 2, "used to decide which flowers to plant", { paragraph: 2 }),
        question("", ["i"], 3, "Maintaining the garden is the most difficult part", { paragraph: 3 }),
        question("", ["iv"], 4, "watering shortly before sunset kept the beds damp for longer", { paragraph: 4 })
      ]
    },
    { type: "sentence", wordLimit: 2, allowNumber: true, items: [
      question("The beds were made using [[blank]].", ["untreated timber"], 1, "built raised beds out of untreated timber"),
      question("The council has the soil checked [[blank]] a year.", ["twice"], 1, "testing the soil twice a year"),
      question("Students excluded observations collected on [[blank]].", ["rainy days"], 2, "set their observations aside on rainy days"),
      question("The water level was recorded every [[blank]].", ["week"], 4, "tracking the water level every week")
    ] }
  ] };
}

function fixtureShortPractice() {
  return { groups: [
    { type: "multiple", items: [
      question("Which changes were made when the project started?", ["A", "C"], 1, "turned a vacant rail yard into a public garden. Residents built raised beds", {
        options: ["An unused railway site was repurposed.", "The volunteers stopped watering.", "Planting beds were constructed.", "A third tank was installed.", "Students moved to another school."]
      }),
      question("Which steps helped manage the garden’s water use?", ["A", "B", "D"], 4, "By tracking the water level every week, gardeners discovered that watering shortly before sunset kept the beds damp for longer. They also use straw mulch to reduce moisture loss", {
        options: ["Checking the water level", "Watering before dusk", "Filling three tanks", "Applying a layer of straw", "Planting trees"]
      })
    ] },
    { type: "information", items: [
      {
        prompt: "A description of how observations were filtered",
        matchQuote: "set their observations aside on rainy days",
        explanation: "下雨时的观测结果被剔除，以便比较相近条件下的数据。"
      },
      {
        prompt: "An example of a planning decision that was reversed",
        matchQuote: "a third tank, but this was never installed",
        explanation: "最初计划安装第三个水箱，但最后没有安装。"
      },
      {
        prompt: "An explanation of why a group needs cooler conditions",
        matchQuote: "older residents who need somewhere cool to rest",
        explanation: "老年居民需要凉快的地方休息。"
      }
    ] },
    { type: "short", wordLimit: 2, allowNumber: false, items: [
      question("What was used for the raised beds?", ["untreated timber"], 1, "built raised beds out of untreated timber"),
      question("What scheduling system helps with maintenance?", ["volunteer rota"], 3, "A volunteer rota helps"),
      question("What is added to the beds to slow moisture loss?", ["straw mulch"], 4, "use straw mulch to reduce moisture loss")
    ] }
  ] };
}

module.exports = { paragraphs, fixturePractice, fixtureShortPractice };
