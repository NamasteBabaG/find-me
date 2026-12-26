// Explicit imports make the inactive catalog independent of the checkout
// directory. Never turn a requested route or a user string into a filename.
import explorersScene1 from "./explorers/time-dinovalley/scene.json";
import explorersSpare1 from "./spares/explorers/time-dinovalley.json";
import explorersScene2 from "./explorers/time-mammoth/scene.json";
import explorersSpare2 from "./spares/explorers/time-mammoth.json";
import explorersScene3 from "./explorers/time-cave-paintings/scene.json";
import explorersSpare3 from "./spares/explorers/time-cave-paintings.json";
import explorersScene4 from "./explorers/time-flying-sandals/scene.json";
import explorersSpare4 from "./spares/explorers/time-flying-sandals.json";
import explorersScene5 from "./explorers/time-snail-knights/scene.json";
import explorersSpare5 from "./spares/explorers/time-snail-knights.json";
import explorersScene6 from "./explorers/time-wing-workshop/scene.json";
import explorersSpare6 from "./spares/explorers/time-wing-workshop.json";
import explorersScene7 from "./explorers/time-turtle-island/scene.json";
import explorersSpare7 from "./spares/explorers/time-turtle-island.json";
import explorersScene8 from "./explorers/time-steam-sheep/scene.json";
import explorersSpare8 from "./spares/explorers/time-steam-sheep.json";
import explorersScene9 from "./explorers/time-moon-orchard/scene.json";
import explorersSpare9 from "./spares/explorers/time-moon-orchard.json";
import detectivesScene1 from "./detectives/time-dinovalley/scene.json";
import detectivesSpare1 from "./spares/detectives/time-dinovalley.json";
import detectivesScene2 from "./detectives/time-mammoth/scene.json";
import detectivesSpare2 from "./spares/detectives/time-mammoth.json";
import detectivesScene3 from "./detectives/time-cave-paintings/scene.json";
import detectivesSpare3 from "./spares/detectives/time-cave-paintings.json";
import detectivesScene4 from "./detectives/time-flying-sandals/scene.json";
import detectivesSpare4 from "./spares/detectives/time-flying-sandals.json";
import detectivesScene5 from "./detectives/time-snail-knights/scene.json";
import detectivesSpare5 from "./spares/detectives/time-snail-knights.json";
import detectivesScene6 from "./detectives/time-wing-workshop/scene.json";
import detectivesSpare6 from "./spares/detectives/time-wing-workshop.json";
import detectivesScene7 from "./detectives/time-turtle-island/scene.json";
import detectivesSpare7 from "./spares/detectives/time-turtle-island.json";
import detectivesScene8 from "./detectives/time-steam-sheep/scene.json";
import detectivesSpare8 from "./spares/detectives/time-steam-sheep.json";
import detectivesScene9 from "./detectives/time-moon-orchard/scene.json";
import detectivesSpare9 from "./spares/detectives/time-moon-orchard.json";

export const placementFiles = {
  explorers: {
    scenes: [explorersScene1, explorersScene2, explorersScene3, explorersScene4, explorersScene5, explorersScene6, explorersScene7, explorersScene8, explorersScene9],
    spares: [explorersSpare1, explorersSpare2, explorersSpare3, explorersSpare4, explorersSpare5, explorersSpare6, explorersSpare7, explorersSpare8, explorersSpare9],
  },
  detectives: {
    scenes: [detectivesScene1, detectivesScene2, detectivesScene3, detectivesScene4, detectivesScene5, detectivesScene6, detectivesScene7, detectivesScene8, detectivesScene9],
    spares: [detectivesSpare1, detectivesSpare2, detectivesSpare3, detectivesSpare4, detectivesSpare5, detectivesSpare6, detectivesSpare7, detectivesSpare8, detectivesSpare9],
  },
} as const;
