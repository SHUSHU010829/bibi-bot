import axios from "axios";
import logger = require("./logger");

async function getPoem() {
  const apiUrl = "https://v1.jinrishici.com/all.json";

  try {
    const response = await axios.get(apiUrl);
    if (response.status !== 200) {
      return null;
    }
    return response.data;
  } catch (error) {
    logger.error(`An error occurred inside the poem data:\n${error}`);
    return null;
  }
}

export = getPoem;
