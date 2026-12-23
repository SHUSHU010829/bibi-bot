import axios from "axios";
import logger = require("./logger");

async function getAnswer() {
  const apiUrl = "https://oiapi.net/API/BOfA";

  try {
    const response = await axios.get(apiUrl);
    if (response.status !== 200) {
      return "今天回答不出來：）";
    }
    return response.data;
  } catch (error) {
    logger.error(`An error occurred inside the getAnswer:\n${error}`);
    return null;
  }
}

export = getAnswer;
